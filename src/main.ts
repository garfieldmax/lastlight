import './style.css';

import { Input } from './core/input';
import { resetGameSystems, updateGame } from './game/game';
import { createGame } from './game/state';
import { resetBaseSystem } from './game/systems/base';
import type { GameState, Setup } from './game/types';
import { Renderer } from './render/render';
import { Hud } from './ui/hud';
import { mountMenu } from './ui/menu';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const menuRoot = document.getElementById('menu') as HTMLElement;
const gameOverRoot = document.getElementById('gameover') as HTMLElement;
const gameOverReason = document.getElementById('gameover-reason') as HTMLElement;
const gameOverStats = document.getElementById('gameover-stats') as HTMLElement;
const restartBtn = document.getElementById('restart') as HTMLButtonElement;

const input = new Input();
const renderer = new Renderer(canvas);
const hud = new Hud();

let state: GameState | null = null;
let paused = false;
let timeScale = 1;
let lastTime = performance.now();

function startRun(setup: Setup): void {
  resetGameSystems();
  resetBaseSystem();
  state = createGame(setup);
  paused = false;
  timeScale = 1;
  menuRoot.hidden = true;
  gameOverRoot.hidden = true;
  hud.show();
  // Debug handle: inspect or poke the live state from the console.
  (window as unknown as { game: GameState | null }).game = state;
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

mountMenu(menuRoot, startRun);

function frame(now: number): void {
  const rawDt = Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;

  if (state) {
    if (input.wasPressed('KeyP')) paused = !paused;
    if (input.wasPressed('KeyT')) timeScale = timeScale === 1 ? 4 : timeScale === 4 ? 16 : 1;

    const wasOver = state.phase === 'over';
    if (!paused && !wasOver) {
      updateGame(state, input, rawDt * timeScale);
      if (state.phase === 'over') endRun(state);
    }

    renderer.draw(state);
    hud.update(state);
  }

  input.endFrame();
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
