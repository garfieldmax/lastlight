import type { Input } from '../core/input';
import { CONFIG, NIGHT_START } from './config';
import { pushLog } from './state';
import { updateBase } from './systems/base';
import { updatePlayer } from './systems/player';
import { updateSurvivors } from './systems/survivors';
import { spawnWave, updateThreats } from './systems/threats';
import type { GameState } from './types';

let trickleCarry = 0;

export function resetGameSystems(): void {
  trickleCarry = 0;
}

export function updateGame(state: GameState, input: Input, dt: number): void {
  if (state.phase === 'over') return;

  state.elapsed += dt;
  updatePlayer(state, input, dt);
  updateSurvivors(state, dt);

  if (state.phase === 'prep') {
    state.prepRemaining -= dt;
    if (state.prepRemaining <= 0) beginApocalypse(state);
    return;
  }

  updateClock(state, dt);
  updateThreats(state, dt);
  updateBase(state, dt);
}

function beginApocalypse(state: GameState): void {
  state.prepRemaining = 0;
  state.phase = 'apocalypse';
  state.dayProgress = NIGHT_START - 0.1; // dusk falls almost immediately
  pushLog(state, 'It begins.', 'bad');
}

function updateClock(state: GameState, dt: number): void {
  state.dayProgress += dt / CONFIG.dayLength;

  while (state.dayProgress >= 1) {
    state.dayProgress -= 1;
    state.nightsSurvived += 1;
    state.waveSpawned = false;
    pushLog(state, `Dawn. ${state.nightsSurvived} night(s) survived.`, 'good');
  }

  const isNight = state.dayProgress >= NIGHT_START;
  if (isNight !== state.night) {
    state.night = isNight;
    if (isNight) pushLog(state, 'Night falls. They are coming.', 'bad');
  }

  if (state.night && !state.waveSpawned) {
    state.waveSpawned = true;
    const count = CONFIG.threats.baseWave + state.nightsSurvived * CONFIG.threats.wavePerNight;
    spawnWave(state, count);
    pushLog(state, `A wave of ${count} is closing in.`, 'bad');
  }

  if (!state.night) {
    trickleCarry += (CONFIG.threats.dayTricklePerMin * dt) / 60;
    while (trickleCarry >= 1) {
      trickleCarry -= 1;
      spawnWave(state, 1);
    }
  }
}
