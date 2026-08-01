import { CONFIG } from '../config';
import { homeSurvivors, pushLog } from '../state';
import type { GameState } from '../types';

export function updateBase(state: GameState, dt: number): void {
  const mouths = homeSurvivors(state).length;
  const livingPlayers = state.players.filter((player) => player.hp > 0);
  const perMin =
    mouths * CONFIG.base.foodPerSurvivorPerMin +
    livingPlayers.length * CONFIG.base.foodPlayerPerMin;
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
  state.runtime.starveTick += dt;
  while (state.runtime.starveTick >= 1) {
    state.runtime.starveTick -= 1;
    for (const player of livingPlayers) player.hp = Math.max(0, player.hp - 1.5);
    for (const s of homeSurvivors(state)) s.hp -= 1.2;
    for (const s of state.survivors) {
      if (s.status === 'home' && s.hp <= 0) {
        pushLog(state, `${s.name} starved.`, 'bad');
      }
    }
    if (state.players.every((player) => player.hp <= 0)) {
      state.phase = 'over';
      state.gameOverReason = 'Everyone starved in the base.';
    }
  }
}

/** Food remaining, in minutes, at the current burn rate. */
export function foodRunwayMinutes(state: GameState): number {
  const mouths = homeSurvivors(state).length;
  const livingPlayers = state.players.filter((player) => player.hp > 0).length;
  const burn =
    mouths * CONFIG.base.foodPerSurvivorPerMin +
    livingPlayers * CONFIG.base.foodPlayerPerMin;
  const produce =
    homeSurvivors(state).filter((s) => s.job === 'forager').length * CONFIG.jobs.forageFoodPerMin;
  const net = burn - produce;
  if (net <= 0) return Infinity;
  return state.store.food / net;
}
