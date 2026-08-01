import { randomBytes, randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { debugFastForward, updateGame } from '../src/game/game';
import { createGame } from '../src/game/state';
import type { PlayerAction, PlayerCommand, Setup } from '../src/game/types';
import {
  toWireState,
  type AccountProfile,
  type ClientMessage,
  type LobbyMember,
  type ServerMessage,
} from '../src/net/protocol';

const TICK_MS = 50;
const INPUT_LEASE_MS = 250;
const BROADCAST_EVERY_TICKS = 1;
const EMPTY_ROOM_TTL_MS = 5 * 60_000;
const CLEANUP_INTERVAL_MS = 30_000;
const ACTIONS = new Set<PlayerAction>([
  'attack',
  'interact',
  'reinforce',
  'heal',
  'job-forager',
  'job-builder',
  'job-guard',
]);

interface Member {
  profile: AccountProfile;
  socket: WebSocket | null;
  sentRunId: string | null;
}

interface PendingCommand {
  move: { x: number; y: number };
  interactHeld: boolean;
  actions: PlayerAction[];
  receivedAt: number;
}

export interface RegistrationClaim {
  token: string;
  id: string;
}

interface Room {
  token: string;
  hostId: string;
  origin: string;
  setup: Setup;
  members: Map<string, Member>;
  state: ReturnType<typeof createGame> | null;
  commands: Map<string, PendingCommand>;
  paused: boolean;
  timeScale: 1 | 4 | 16;
  tickSerial: number;
  lastTickMs: number;
  initialContainerAmounts: Map<number, number> | null;
  emptySince: number | null;
  registrationClaimId: string | null;
}

export interface RoomInfo {
  setup: Setup;
  started: boolean;
  seatsTaken: number;
}

export class RoomManager {
  private rooms = new Map<string, Room>();
  private interval: NodeJS.Timeout;
  private cleanupInterval: NodeJS.Timeout;

  constructor() {
    this.interval = setInterval(() => this.tick(), TICK_MS);
    this.interval.unref();
    this.cleanupInterval = setInterval(() => this.pruneEmpty(), CLEANUP_INTERVAL_MS);
    this.cleanupInterval.unref();
  }

  create(host: AccountProfile, setup: Setup, origin: string): { token: string; joinUrl: string } {
    const token = randomBytes(24).toString('base64url');
    const room: Room = {
      token,
      hostId: host.id,
      origin,
      setup,
      members: new Map([[host.id, { profile: host, socket: null, sentRunId: null }]]),
      state: null,
      commands: new Map(),
      paused: true,
      timeScale: 1,
      tickSerial: 0,
      lastTickMs: 0,
      initialContainerAmounts: null,
      emptySince: Date.now(),
      registrationClaimId: null,
    };
    this.rooms.set(token, room);
    return { token, joinUrl: `${origin}/join/${token}` };
  }

  info(token: string): RoomInfo | null {
    const room = this.rooms.get(token);
    if (!room) return null;
    return {
      setup: room.setup,
      started: room.state !== null,
      seatsTaken: room.members.size,
    };
  }

  claimRegistration(token: string): RegistrationClaim | null {
    const room = this.rooms.get(token);
    if (!room || room.state || room.members.size >= 2 || room.registrationClaimId) return null;
    const claim = { token, id: randomUUID() };
    room.registrationClaimId = claim.id;
    return claim;
  }

  reserveRegistration(profile: AccountProfile, claim: RegistrationClaim): boolean {
    const room = this.rooms.get(claim.token);
    if (
      !room ||
      room.registrationClaimId !== claim.id ||
      room.state ||
      room.members.size >= 2
    ) {
      return false;
    }
    room.registrationClaimId = null;
    room.members.set(profile.id, { profile, socket: null, sentRunId: null });
    this.broadcastLobby(room);
    return true;
  }

  releaseRegistration(claim: RegistrationClaim): void {
    const room = this.rooms.get(claim.token);
    if (room?.registrationClaimId === claim.id) room.registrationClaimId = null;
  }

  connect(profile: AccountProfile, token: string, socket: WebSocket): void {
    const room = this.rooms.get(token);
    if (!room) return closeWith(socket, 'That room no longer exists.');

    const existing = room.members.get(profile.id);
    if (!existing && room.state) return closeWith(socket, 'This run has already started.');
    if (!existing && room.members.size >= 2) return closeWith(socket, 'This room already has two players.');

    if (existing?.socket && existing.socket !== socket) existing.socket.close(1000, 'Reconnected');
    room.emptySince = null;
    room.members.set(profile.id, {
      profile,
      socket,
      sentRunId: null,
    });
    room.commands.set(profile.id, idleCommand());
    const player = room.state?.players.find((candidate) => candidate.id === profile.id);
    if (player) player.connected = true;

    send(socket, {
      type: 'welcome',
      playerId: profile.id,
      hostId: room.hostId,
      roomToken: room.token,
    });
    if (room.state) this.broadcastState(room);
    else this.broadcastLobby(room);

    socket.on('message', (data) => this.onMessage(room, profile.id, data.toString()));
    socket.on('close', () => {
      const member = room.members.get(profile.id);
      if (member?.socket !== socket) return;
      member.socket = null;
      room.commands.set(profile.id, idleCommand());
      const current = room.state?.players.find((candidate) => candidate.id === profile.id);
      if (current) current.connected = false;
      const anyoneConnected = [...room.members.values()].some((candidate) => candidate.socket);
      if (!anyoneConnected) room.emptySince = Date.now();
      if (room.state) {
        if (!anyoneConnected) room.paused = true;
        this.broadcastState(room);
      } else {
        this.broadcastLobby(room);
      }
    });
  }

  close(): void {
    clearInterval(this.interval);
    clearInterval(this.cleanupInterval);
    for (const room of this.rooms.values()) {
      for (const member of room.members.values()) member.socket?.close(1001, 'Server stopping');
    }
    this.rooms.clear();
  }

  pruneEmpty(now = Date.now()): void {
    for (const [token, room] of this.rooms) {
      if (room.emptySince !== null && now - room.emptySince >= EMPTY_ROOM_TTL_MS) {
        this.rooms.delete(token);
      }
    }
  }

  private onMessage(room: Room, userId: string, raw: string): void {
    let message: ClientMessage;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || typeof (parsed as { type?: unknown }).type !== 'string') {
        return this.error(room, userId, 'Malformed message.');
      }
      message = parsed as ClientMessage;
    } catch {
      return this.error(room, userId, 'Malformed message.');
    }

    if (message.type === 'input') {
      if (!room.state) return;
      const command = sanitizeCommand(message.command);
      if (!command) return this.error(room, userId, 'Invalid input.');
      const pending = room.commands.get(userId) ?? idleCommand();
      pending.move = command.move;
      pending.interactHeld = command.interactHeld;
      pending.receivedAt = performance.now();
      pending.actions.push(...command.actions);
      if (pending.actions.length > 16) pending.actions.splice(0, pending.actions.length - 16);
      room.commands.set(userId, pending);
      return;
    }

    if (message.type === 'ping') {
      if (!Number.isSafeInteger(message.id) || !Number.isFinite(message.sentAt)) return;
      const socket = room.members.get(userId)?.socket;
      if (socket) send(socket, { type: 'pong', id: message.id, sentAt: message.sentAt });
      return;
    }

    if (userId !== room.hostId) return this.error(room, userId, 'Only the host can do that.');
    if (message.type === 'start') {
      if (room.state) return;
      const members = [...room.members.values()];
      if (members.some((member) => !member.socket)) {
        return this.error(room, userId, 'Wait for the other player to reconnect before starting.');
      }
      const profiles = members
        .map((member) => member.profile)
        .sort((a, b) => Number(b.id === room.hostId) - Number(a.id === room.hostId));
      const state = createGame(
        room.setup,
        profiles.map((profile) => ({
          id: profile.id,
          username: profile.username,
          speciesId: profile.speciesId,
          appearance: profile.appearance,
        })),
        randomUUID(),
      );
      room.state = state;
      room.initialContainerAmounts = new Map(
        state.containers.map((container) => [container.id, container.amount]),
      );
      room.paused = false;
      room.timeScale = 1;
      this.broadcastState(room);
      return;
    }
    if (message.type === 'time') {
      if (
        !room.state ||
        typeof message.paused !== 'boolean' ||
        ![1, 4, 16].includes(message.scale)
      ) {
        return;
      }
      room.paused = message.paused;
      room.timeScale = message.scale;
      this.broadcastState(room);
      return;
    }
    if (message.type === 'debug-advance' && room.state) {
      debugFastForward(room.state);
      this.broadcastState(room);
    }
  }

  private tick(): void {
    for (const room of this.rooms.values()) {
      if (!room.state || room.paused || room.state.phase === 'over') continue;
      const commands = new Map<string, PlayerCommand>();
      const now = performance.now();
      for (const player of room.state.players) {
        const pending = room.commands.get(player.id) ?? idleCommand();
        const fresh = now - pending.receivedAt <= INPUT_LEASE_MS;
        commands.set(player.id, {
          move: fresh ? { ...pending.move } : { x: 0, y: 0 },
          interactHeld: fresh && pending.interactHeld,
          actions: pending.actions.splice(0),
        });
        if (!fresh) {
          pending.move = { x: 0, y: 0 };
          pending.interactHeld = false;
        }
      }
      const tickStartedAt = performance.now();
      updateGame(room.state, commands, (TICK_MS / 1000) * room.timeScale);
      room.lastTickMs = performance.now() - tickStartedAt;
      room.tickSerial++;
      const ended = room.state.gameOverReason !== null;
      if (room.tickSerial % BROADCAST_EVERY_TICKS === 0 || ended) {
        this.broadcastState(room);
      }
    }
  }

  private broadcastLobby(room: Room): void {
    const members: LobbyMember[] = [...room.members.values()].map((member) => ({
      ...member.profile,
      connected: member.socket !== null,
    }));
    this.broadcast(room, {
      type: 'lobby',
      hostId: room.hostId,
      members,
      joinUrl: `${room.origin}/join/${room.token}`,
      setup: room.setup,
    });
  }

  private broadcastState(room: Room): void {
    if (!room.state) return;
    for (const member of room.members.values()) {
      const socket = member.socket;
      if (socket?.readyState !== WebSocket.OPEN) continue;
      const includeWorld = member.sentRunId !== room.state.id;
      const initialContainerAmounts = room.initialContainerAmounts;
      if (!initialContainerAmounts) throw new Error('Started room has no container baseline.');
      const state = toWireState(room.state, includeWorld, initialContainerAmounts);
      if (includeWorld) member.sentRunId = room.state.id;
      send(socket, {
        type: 'state',
        hostId: room.hostId,
        paused: room.paused,
        timeScale: room.timeScale,
        serverTickMs: room.lastTickMs,
        state,
      });
    }
  }

  private broadcast(room: Room, message: ServerMessage): void {
    for (const member of room.members.values()) {
      const socket = member.socket;
      if (socket?.readyState === WebSocket.OPEN) send(socket, message);
    }
  }

  private error(room: Room, userId: string, message: string): void {
    const socket = room.members.get(userId)?.socket;
    if (socket) send(socket, { type: 'error', message });
  }
}

function sanitizeCommand(value: PlayerCommand): PlayerCommand | null {
  if (!value || !value.move || !Array.isArray(value.actions)) return null;
  let x = Number(value.move.x);
  let y = Number(value.move.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const length = Math.hypot(x, y);
  if (length > 1) {
    x /= length;
    y /= length;
  }
  const actions = value.actions.filter((action): action is PlayerAction => ACTIONS.has(action));
  return {
    move: { x, y },
    interactHeld: value.interactHeld === true,
    actions: actions.slice(0, 8),
  };
}

function idleCommand(): PendingCommand {
  return { move: { x: 0, y: 0 }, interactHeld: false, actions: [], receivedAt: -Infinity };
}

function send(socket: WebSocket, message: ServerMessage): void {
  socket.send(JSON.stringify(message));
}

function closeWith(socket: WebSocket, message: string): void {
  send(socket, { type: 'error', message });
  socket.close(1008, message);
}
