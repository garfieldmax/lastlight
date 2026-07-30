import './style.css';

import { getMode } from './content/modes';
import { Input } from './core/input';
import { debugFastForward, resetGameSystems, updateGame } from './game/game';
import { createGame } from './game/state';
import { resetBaseSystem } from './game/systems/base';
import type { GameState, Setup } from './game/types';
import { SceneRenderer } from './render/scene';
import { mountCreator } from './ui/creator';
import { Hud } from './ui/hud';
import { mountMenu, type RunChoice } from './ui/menu';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const menuRoot = document.getElementById('menu') as HTMLElement;
const creatorRoot = document.getElementById('creator') as HTMLElement;
const gameOverRoot = document.getElementById('gameover') as HTMLElement;
const gameOverReason = document.getElementById('gameover-reason') as HTMLElement;
const gameOverStats = document.getElementById('gameover-stats') as HTMLElement;
const restartBtn = document.getElementById('restart') as HTMLButtonElement;

let state: GameState | null = null;
let choice: RunChoice | null = null;
let paused = false;
let timeScale = 1;
let lastTime = performance.now();

const input = new Input();
const renderer = new SceneRenderer(canvas);
const hud = new Hud({
  onSpeed: (scale) => {
    timeScale = scale;
    paused = false;
  },
  onTogglePause: () => {
    paused = !paused;
  },
  onDebugAdvance: () => {
    if (state) debugFastForward(state);
  },
});

const creator = mountCreator(
  creatorRoot,
  () => {
    creator.close();
    menuRoot.hidden = false;
  },
  (result) => {
    if (!choice) return;
    creator.close();
    startRun({ ...choice, speciesId: result.speciesId, appearance: result.appearance });
  },
);

mountMenu(menuRoot, (next) => {
  choice = next;
  menuRoot.hidden = true;
  creator.open(getMode(next.mode));
});

function startRun(setup: Setup): void {
  resetGameSystems();
  resetBaseSystem();
  state = createGame(setup);
  paused = false;
  timeScale = 1;
  menuRoot.hidden = true;
  gameOverRoot.hidden = true;
  hud.show();
  renderer.resize();
  // Debug handles: inspect or poke the live state and camera from the console.
  // `tools/shots.ts` drives both to pose the world for screenshots.
  const debug = window as unknown as { game: GameState | null; renderer: SceneRenderer };
  debug.game = state;
  debug.renderer = renderer;
}

function endRun(current: GameState): void {
  gameOverReason.textContent = current.gameOverReason ?? 'Everything went dark.';
  const rescued = current.survivors.filter((s) => s.status !== 'waiting').length;
  gameOverStats.textContent =
    `Nights survived: ${current.nightsSurvived} · Survivors rescued: ${rescued} · ` +
    `Walls: level ${current.base.wallLevel}`;
  gameOverRoot.hidden = false;
}

restartBtn.addEventListener('click', () => {
  state = null;
  gameOverRoot.hidden = true;
  hud.hide();
  menuRoot.hidden = false;
});

function frame(now: number): void {
  const rawDt = Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;

  if (state) {
    if (input.wasPressed('KeyP')) paused = !paused;
    if (input.wasPressed('KeyC')) renderer.resetView();
    if (input.wasPressed('KeyT')) timeScale = timeScale === 1 ? 4 : timeScale === 4 ? 16 : 1;

    // Movement is screen-relative, so the camera tells the input which way is
    // "forward" before the player system reads a direction from it.
    input.viewYaw = renderer.viewYaw;

    // Read the phase into a local so narrowing does not hide the update below.
    const phaseBefore = state.phase;
    if (!paused && phaseBefore !== 'over') {
      updateGame(state, input, rawDt * timeScale);
      if (state.phase === 'over') endRun(state);
    }

    renderer.draw(state);
    hud.update(state, { timeScale, paused });
  }

  input.endFrame();
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
