import { dist } from '../../core/math';
import { CONFIG } from '../config';
import { pushLog } from '../state';
import type { GameState, Survivor } from '../types';
import { moveWithCollision } from '../world';

const SURVIVOR_RADIUS = 8;
const FOLLOW_DISTANCE = 34;
const FOLLOW_SPEED = 145;

export function updateSurvivors(state: GameState, dt: number): void {
  const baseRadius = CONFIG.base.radiusTiles * CONFIG.tile;

  for (const s of state.survivors) {
    if (s.status === 'following') {
      followPlayer(state, s, dt);
      if (dist(s.pos, state.base.pos) <= baseRadius) {
        s.status = 'home';
        pushLog(state, `${s.name} joined the base.`, 'good');
      }
    } else if (s.status === 'home') {
      driftInsideBase(state, s, dt);
    }
  }

  applyJobs(state, dt);
  state.survivors = state.survivors.filter((s) => s.hp > 0);
}

function followPlayer(state: GameState, s: Survivor, dt: number): void {
  const target = state.player.pos;
  const d = dist(s.pos, target);
  if (d <= FOLLOW_DISTANCE) return;
  const dx = target.x - s.pos.x;
  const dy = target.y - s.pos.y;
  const len = Math.hypot(dx, dy) || 1;
  moveWithCollision(
    state.tiles,
    s.pos,
    (dx / len) * FOLLOW_SPEED * dt,
    (dy / len) * FOLLOW_SPEED * dt,
    SURVIVOR_RADIUS,
    s.flies,
  );
}

/**
 * Home survivors walk to a stable spot of their own inside the perimeter, so
 * the base reads as a group of people rather than one stack of bodies.
 */
function driftInsideBase(state: GameState, s: Survivor, dt: number): void {
  const ring = CONFIG.base.radiusTiles * CONFIG.tile * 0.55;
  // Golden-angle spread keyed on id: deterministic and never clustered.
  const angle = s.id * 2.39996;
  const spot = {
    x: state.base.pos.x + Math.cos(angle) * ring,
    y: state.base.pos.y + Math.sin(angle) * ring,
  };
  const d = dist(s.pos, spot);
  if (d <= 6) return;
  const dx = spot.x - s.pos.x;
  const dy = spot.y - s.pos.y;
  const len = Math.hypot(dx, dy) || 1;
  moveWithCollision(
    state.tiles,
    s.pos,
    (dx / len) * 90 * dt,
    (dy / len) * 90 * dt,
    SURVIVOR_RADIUS,
    s.flies,
  );
}

function applyJobs(state: GameState, dt: number): void {
  let foragers = 0;
  let builders = 0;
  for (const s of state.survivors) {
    if (s.status !== 'home') continue;
    if (s.job === 'forager') foragers++;
    else if (s.job === 'builder') builders++;
  }

  if (foragers > 0) {
    state.store.food += (foragers * CONFIG.jobs.forageFoodPerMin * dt) / 60;
  }

  if (builders > 0 && state.base.wallHp < state.base.wallMaxHp) {
    const wanted = builders * CONFIG.jobs.repairHpPerSec * dt;
    const scrapNeeded = wanted * CONFIG.base.repairScrapPerHp;
    const affordable = Math.min(wanted, state.store.scrap / CONFIG.base.repairScrapPerHp);
    if (affordable > 0) {
      state.base.wallHp = Math.min(state.base.wallMaxHp, state.base.wallHp + affordable);
      state.store.scrap = Math.max(0, state.store.scrap - Math.min(scrapNeeded, state.store.scrap));
    }
  }
}

export function guardDamage(state: GameState): number {
  const guards = state.survivors.filter((s) => s.status === 'home' && s.job === 'guard').length;
  return guards * CONFIG.jobs.guardDps;
}
