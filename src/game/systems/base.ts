import { CONFIG } from '../config';
import { homeSurvivors, pushLog } from '../state';
import type { GameState } from '../types';

let starveTick = 0;

export function resetBaseSystem(): void {
  starveTick = 0;
}

export function updateBase(state: GameState, dt: number): void {
  const mouths = homeSurvivors(state).length;
  const perMin = mouths * CONFIG.base.foodPerSurvivorPerMin + CONFIG.base.foodPlayerPerMin;
  const eaten = (perMin * dt) / 60;

  if (state.store.food >= eaten) {
    state.store.food -= eaten;
    if (state.starving) {
      state.starving = false;
      pushLog(state, 'There is food again.', 'good');
    }
    return;
  }

  state.store.food = 0;
  if (!state.starving) {
    state.starving = true;
    pushLog(state, 'The stores are empty. People are starving.', 'bad');
  }

  // Starvation bites once a second rather than every frame.
  starveTick += dt;
  while (starveTick >= 1) {
    starveTick -= 1;
    state.player.hp = Math.max(0, state.player.hp - 1.5);
    for (const s of homeSurvivors(state)) s.hp -= 1.2;
    for (const s of state.survivors) {
      if (s.status === 'home' && s.hp <= 0) {
        pushLog(state, `${s.name} starved.`, 'bad');
      }
    }
    if (state.player.hp <= 0) {
      state.phase = 'over';
      state.gameOverReason = 'You starved in your own base.';
    }
  }
}

/** Food remaining, in minutes, at the current burn rate. */
export function foodRunwayMinutes(state: GameState): number {
  const mouths = homeSurvivors(state).length;
  const burn = mouths * CONFIG.base.foodPerSurvivorPerMin + CONFIG.base.foodPlayerPerMin;
  const produce =
    homeSurvivors(state).filter((s) => s.job === 'forager').length * CONFIG.jobs.forageFoodPerMin;
  const net = burn - produce;
  if (net <= 0) return Infinity;
  return state.store.food / net;
}
