import './style.css';

import { getMode } from './content/modes';
import { Input } from './core/input';
import type { GameState, PlayerAction, PlayerCommand, Setup } from './game/types';
import { createRoom, getRoom, getSession, saveProfile } from './net/client';
import { fromWireState, type AccountProfile, type ClientMessage, type ServerMessage } from './net/protocol';
import { SnapshotInterpolator } from './net/snapshot-interpolator';
import { SceneRenderer } from './render/scene';
import { mountAuth } from './ui/auth';
import { mountCreator } from './ui/creator';
import { Hud } from './ui/hud';
import { mountLobby } from './ui/lobby';
import { mountMenu, type RunChoice } from './ui/menu';
import { NetworkDebug } from './ui/network-debug';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const authRoot = document.getElementById('auth') as HTMLElement;
const menuRoot = document.getElementById('menu') as HTMLElement;
const creatorRoot = document.getElementById('creator') as HTMLElement;
const lobbyRoot = document.getElementById('lobby') as HTMLElement;
const networkStatus = document.getElementById('network-status') as HTMLElement;
const gameOverRoot = document.getElementById('gameover') as HTMLElement;
const gameOverReason = document.getElementById('gameover-reason') as HTMLElement;
const gameOverStats = document.getElementById('gameover-stats') as HTMLElement;
const restartBtn = document.getElementById('restart') as HTMLButtonElement;
const networkDebug = new NetworkDebug(document.getElementById('network-debug') as HTMLElement);
const snapshots = new SnapshotInterpolator();

let state: GameState | null = null;
let profile: AccountProfile | null = null;
let choice: RunChoice | null = null;
let socket: WebSocket | null = null;
let roomToken: string | null = joinTokenFromPath();
let localPlayerId: string | null = null;
let hostId: string | null = null;
let paused = true;
let timeScale: 1 | 4 | 16 = 1;
let reconnectTimer: number | null = null;
let socketGeneration = 0;
let activeRunId: string | null = null;
let pingSerial = 0;

const input = new Input();
const renderer = new SceneRenderer(canvas);
const hud = new Hud({
  onSpeed: (scale) => setTime(false, scale as 1 | 4 | 16),
  onTogglePause: () => setTime(!paused, timeScale),
  onDebugAdvance: () => send({ type: 'debug-advance' }),
});
const lobby = mountLobby(lobbyRoot, () => send({ type: 'start' }));

const creator = mountCreator(
  creatorRoot,
  () => {
    creator.close();
    if (roomToken) window.location.href = '/';
    else menuRoot.hidden = false;
  },
  (result) => {
    void finishCharacter(result);
  },
);

menuRoot.hidden = true;
mountMenu(menuRoot, (next) => {
  choice = next;
  menuRoot.hidden = true;
  creator.open(getMode(next.mode), profile ?? undefined);
});

restartBtn.addEventListener('click', () => {
  window.location.href = '/';
});

void begin();

async function begin(): Promise<void> {
  try {
    const current = await getSession();
    if (current) return enterAuthenticated(current);
    mountAuth(authRoot, roomToken, (account) => void enterAuthenticated(account));
  } catch (error) {
    showNetworkError(error);
  }
}

async function enterAuthenticated(account: AccountProfile): Promise<void> {
  profile = account;
  authRoot.hidden = true;
  if (!roomToken) {
    menuRoot.hidden = false;
    return;
  }
  try {
    const room = await getRoom(roomToken);
    choice = room.setup;
    if (room.started) connectRoom(roomToken);
    else creator.open(getMode(room.setup.mode), account);
  } catch (error) {
    showNetworkError(error);
  }
}

async function finishCharacter(result: { speciesId: string; appearance: AccountProfile['appearance'] }): Promise<void> {
  try {
    profile = await saveProfile(result);
    creator.close();
    if (roomToken) {
      connectRoom(roomToken);
      return;
    }
    if (!choice) throw new Error('Choose a run first.');
    const room = await createRoom(choice as Setup);
    roomToken = room.token;
    history.replaceState(null, '', `/join/${room.token}`);
    connectRoom(room.token);
  } catch (error) {
    showNetworkError(error);
  }
}

function connectRoom(token: string): void {
  if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
  const generation = ++socketGeneration;
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  const next = new WebSocket(`${scheme}://${location.host}/ws?room=${encodeURIComponent(token)}`);
  socket = next;
  networkDebug.setConnection('connecting');
  setNetworkStatus('Connecting…');

  next.addEventListener('open', () => {
    networkDebug.setConnection(
      next.extensions.includes('permessage-deflate') ? 'connected+deflate' : 'connected',
    );
    setNetworkStatus('');
  });
  next.addEventListener('message', (event) => {
    const raw = String(event.data);
    let message: ServerMessage;
    try {
      message = JSON.parse(raw) as ServerMessage;
    } catch {
      return setNetworkStatus('Received an invalid server message.');
    }
    if (message.type === 'state') networkDebug.recordSnapshot(raw.length, message.serverTickMs);
    handleServerMessage(message);
  });
  next.addEventListener('close', (event) => {
    if (generation !== socketGeneration) return;
    if (event.code === 1008) {
      networkDebug.setConnection('refused');
      setNetworkStatus(event.reason || 'The server refused this room connection.');
      return;
    }
    networkDebug.setConnection('reconnecting');
    setNetworkStatus('Connection lost. Reconnecting…');
    reconnectTimer = window.setTimeout(() => connectRoom(token), 1200);
  });
  next.addEventListener('error', () => {
    networkDebug.setConnection('problem');
    setNetworkStatus('Connection problem…');
  });
}

function handleServerMessage(message: ServerMessage): void {
  if (message.type === 'error') {
    lobby.error(message.message);
    setNetworkStatus(message.message);
    return;
  }
  if (message.type === 'welcome') {
    localPlayerId = message.playerId;
    hostId = message.hostId;
    return;
  }
  if (message.type === 'pong') {
    networkDebug.recordPong(message.sentAt);
    return;
  }
  if (message.type === 'lobby') {
    hostId = message.hostId;
    if (localPlayerId) lobby.update(message.hostId, localPlayerId, message.members, message.joinUrl);
    return;
  }
  hostId = message.hostId;
  paused = message.paused;
  timeScale = message.timeScale;
  state = fromWireState(message.state, state);
  snapshots.push(state);
  if (activeRunId !== state.id) {
    activeRunId = state.id;
    lobby.hide();
    hud.show();
    renderer.resize();
  }
  setDebugHandles();
  if (state.phase === 'over') endRun(state);
  else gameOverRoot.hidden = true;
}

function setTime(nextPaused: boolean, scale: 1 | 4 | 16): void {
  if (!isHost()) return;
  paused = nextPaused;
  timeScale = scale;
  send({ type: 'time', paused, scale });
}

function send(message: ClientMessage): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function endRun(current: GameState): void {
  gameOverReason.textContent = current.gameOverReason ?? 'Everything went dark.';
  const rescued = current.survivors.filter((survivor) => survivor.status !== 'waiting').length;
  gameOverStats.textContent =
    `Nights survived: ${current.nightsSurvived} · Survivors rescued: ${rescued} · ` +
    `Walls: level ${current.base.wallLevel}`;
  gameOverRoot.hidden = false;
}

function frame(): void {
  const now = performance.now();
  if (input.wasPressed('F3')) networkDebug.toggle();
  if (state && localPlayerId) {
    if (input.wasPressed('KeyC')) renderer.resetView();
    if (isHost() && input.wasPressed('KeyP')) setTime(!paused, timeScale);
    if (isHost() && input.wasPressed('KeyT')) {
      setTime(false, timeScale === 1 ? 4 : timeScale === 4 ? 16 : 1);
    }

    input.viewYaw = renderer.viewYaw;
    if (state.phase !== 'over') send({ type: 'input', command: sampleCommand() });
    renderer.draw(snapshots.sample(now) ?? state, localPlayerId);
    hud.update(state, localPlayerId, { timeScale, paused, canControlTime: isHost() });
  }

  networkDebug.frame(now, socket?.bufferedAmount ?? 0);
  input.endFrame();
  requestAnimationFrame(frame);
}

function sampleCommand(): PlayerCommand {
  const actions: PlayerAction[] = [];
  if (input.wasPressed('Space')) actions.push('attack');
  if (input.wasPressed('KeyE')) actions.push('interact');
  if (input.wasPressed('KeyR')) actions.push('reinforce');
  if (input.wasPressed('KeyH')) actions.push('heal');
  if (input.wasPressed('Digit1')) actions.push('job-forager');
  if (input.wasPressed('Digit2')) actions.push('job-builder');
  if (input.wasPressed('Digit3')) actions.push('job-guard');
  return { move: input.axis(), interactHeld: input.isDown('KeyE'), actions };
}

function isHost(): boolean {
  return !!localPlayerId && localPlayerId === hostId;
}

function setDebugHandles(): void {
  const debug = window as unknown as { game: GameState | null; renderer: SceneRenderer };
  debug.game = state;
  debug.renderer = renderer;
}

function setNetworkStatus(message: string): void {
  networkStatus.textContent = message;
  networkStatus.hidden = !message;
}

function showNetworkError(error: unknown): void {
  setNetworkStatus(error instanceof Error ? error.message : 'Something went wrong.');
}

function joinTokenFromPath(): string | null {
  const match = /^\/join\/([A-Za-z0-9_-]+)$/.exec(location.pathname);
  return match?.[1] ?? null;
}

window.setInterval(() => {
  if (socket?.readyState !== WebSocket.OPEN) return;
  send({ type: 'ping', id: ++pingSerial, sentAt: performance.now() });
}, 1_000);

requestAnimationFrame(frame);
