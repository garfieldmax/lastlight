import { CONFIG, NIGHT_START } from './config';
import { resetNavigation } from './navigation';
import { pushLog } from './state';
import { updateBase } from './systems/base';
import { updatePlayer } from './systems/player';
import { updateSurvivors } from './systems/survivors';
import { spawnWave, updateThreats } from './systems/threats';
import type { GameState, JobId, PlayerCommand, ResourceId } from './types';
import { findOpenNear } from './world';

const IDLE_COMMAND: PlayerCommand = {
  move: { x: 0, y: 0 },
  interactHeld: false,
  actions: [],
};

export function updateGame(
  state: GameState,
  commands: ReadonlyMap<string, PlayerCommand>,
  dt: number,
): void {
  if (state.phase === 'over') return;

  state.elapsed += dt;
  for (const player of state.players) {
    updatePlayer(state, player, commands.get(player.id) ?? IDLE_COMMAND, dt);
  }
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

/**
 * Debug skip: stock the store, move a working crew into the base and end prep.
 *
 * The prep phase is ten minutes of scavenging, which is a long way to walk
 * every time you want to look at a night. Pressing it again during the
 * apocalypse tops the base up and pulls in the next crew.
 */
export function debugFastForward(state: GameState): void {
  if (state.phase === 'over') return;

  for (const [id, amount] of Object.entries(CONFIG.debug.grant)) {
    state.store[id as ResourceId] += amount;
  }

  // One of each job, so the base actually forages, repairs and shoots back.
  const jobs: JobId[] = ['forager', 'builder', 'guard'];
  const waiting = state.survivors.filter((s) => s.status !== 'home');
  const taken = waiting.slice(0, CONFIG.debug.survivors);
  const spot = findOpenNear(state.tiles, state.base.pos);
  taken.forEach((s, i) => {
    s.status = 'home';
    s.job = jobs[i % jobs.length]!;
    s.activity = 'idle';
    s.activityTimer = 0;
    s.workSite = null;
    s.targetThreatId = null;
    resetNavigation(s.navigation);
    // They land together; their first activity routes each one to a job post.
    s.pos.x = spot.x;
    s.pos.y = spot.y;
  });

  pushLog(state, `[debug] Supplies, ${taken.length} hands, and nightfall.`, 'info');

  if (state.phase === 'prep') beginApocalypse(state);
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
    state.runtime.trickleCarry += (CONFIG.threats.dayTricklePerMin * dt) / 60;
    while (state.runtime.trickleCarry >= 1) {
      state.runtime.trickleCarry -= 1;
      spawnWave(state, 1);
    }
  }
}
