import type { Vec } from '../../core/math';
import { dist } from '../../core/math';
import { CONFIG } from '../config';
import {
  buildReachableMask,
  findReachableOpenNear,
  navigate,
  resetNavigation,
} from '../navigation';
import { playerById, pushLog } from '../state';
import type { GameState, JobId, Survivor, SurvivorActivity, Threat } from '../types';
import { Tile } from '../types';
import { isTileTraversable, tileCenter } from '../world';

const GOLDEN_ANGLE = 2.39996;

export function updateSurvivors(state: GameState, dt: number): void {
  const baseRadius = CONFIG.base.radiusTiles * CONFIG.tile;
  const guardClaims = new Map<number, number>();

  for (const survivor of state.survivors) {
    survivor.attackTimer -= dt;
    if (survivor.status === 'waiting') {
      survivor.activity = 'waiting';
      survivor.targetThreatId = null;
      continue;
    }
    if (survivor.status === 'following') {
      followPlayer(state, survivor, dt);
      if (dist(survivor.pos, state.base.pos) <= baseRadius) {
        survivor.status = 'home';
        survivor.followingPlayerId = null;
        survivor.activity = 'idle';
        survivor.workSite = null;
        resetNavigation(survivor.navigation);
        pushLog(state, `${survivor.name} joined the base.`, 'good');
      }
      continue;
    }
    updateHomeSurvivor(state, survivor, dt, guardClaims);
  }

  state.survivors = state.survivors.filter((survivor) => survivor.hp > 0);
}

function followPlayer(state: GameState, survivor: Survivor, dt: number): void {
  survivor.activity = 'following';
  const followed =
    (survivor.followingPlayerId
      ? playerById(state, survivor.followingPlayerId)
      : null) ?? state.players.find((player) => player.hp > 0) ?? null;
  if (!followed) return;
  survivor.followingPlayerId = followed.id;
  const facingLength = Math.hypot(followed.facing.x, followed.facing.y) || 1;
  const fx = followed.facing.x / facingLength;
  const fy = followed.facing.y / facingLength;
  const lane = ((survivor.id % 5) - 2) * 10;
  const trailing = CONFIG.navigation.followDistance + (survivor.id % 3) * 8;
  const target = {
    x: followed.pos.x - fx * trailing - fy * lane,
    y: followed.pos.y - fy * trailing + fx * lane,
  };
  navigate(
    state.tiles,
    survivor.pos,
    survivor.navigation,
    target,
    CONFIG.navigation.followSpeed,
    dt,
    CONFIG.navigation.survivorRadius,
    survivor.flies,
    8,
  );
}

function updateHomeSurvivor(
  state: GameState,
  survivor: Survivor,
  dt: number,
  guardClaims: Map<number, number>,
): void {
  const baseRadius = CONFIG.base.radiusTiles * CONFIG.tile;
  const outside = dist(survivor.pos, state.base.pos) > baseRadius;
  const danger = outside && nearestDanger(state, survivor) !== null;
  const nightRecall = state.night && survivor.job === 'forager';

  if (
    nightRecall &&
    survivor.activity !== 'returning' &&
    (outside || survivor.carriedFood > 0)
  ) {
    startActivity(survivor, 'returning', homeSpot(state, survivor));
  }
  if (danger && survivor.activity !== 'retreating' && survivor.activity !== 'returning') {
    startActivity(survivor, 'retreating', homeSpot(state, survivor));
  }
  if (survivor.activity === 'retreating') {
    survivor.targetThreatId = null;
    if (moveTo(state, survivor, survivor.workSite ?? homeSpot(state, survivor), dt, 10)) {
      depositFood(state, survivor);
      startActivity(survivor, 'idle', null);
    }
    return;
  }

  if (!nightRecall && survivor.carriedFood > 0 && survivor.activity !== 'returning') {
    startActivity(survivor, 'returning', homeSpot(state, survivor));
  }
  if (survivor.activity === 'returning') {
    survivor.targetThreatId = null;
    if (moveTo(state, survivor, survivor.workSite ?? homeSpot(state, survivor), dt, 10)) {
      depositFood(state, survivor);
      startActivity(survivor, 'idle', null);
    }
    return;
  }

  if (nightRecall) {
    updateIdle(state, survivor, dt);
    return;
  }

  if (!activityMatchesJob(survivor.activity, survivor.job)) {
    startActivity(survivor, 'idle', null);
  }

  if (survivor.job === 'forager') updateForager(state, survivor, dt);
  else if (survivor.job === 'builder') updateBuilder(state, survivor, dt);
  else updateGuard(state, survivor, dt, guardClaims);
}

function updateForager(state: GameState, survivor: Survivor, dt: number): void {
  survivor.targetThreatId = null;
  if (survivor.activity === 'foraging') {
    survivor.activityTimer = Math.max(0, survivor.activityTimer - dt);
    if (survivor.activityTimer <= 0) {
      survivor.carriedFood += CONFIG.jobs.forageFoodPerTrip;
      startActivity(survivor, 'returning', homeSpot(state, survivor));
    }
    return;
  }

  if (survivor.activity !== 'to-forage' || !survivor.workSite) {
    const site = forageSite(state, survivor);
    if (!site) {
      updateIdle(state, survivor, dt);
      return;
    }
    startActivity(survivor, 'to-forage', site);
  }
  if (moveTo(state, survivor, survivor.workSite!, dt, 7)) {
    survivor.activity = 'foraging';
    survivor.activityTimer = CONFIG.jobs.forageWorkSeconds;
    resetNavigation(survivor.navigation);
  }
}

function updateBuilder(state: GameState, survivor: Survivor, dt: number): void {
  survivor.targetThreatId = null;
  if (state.base.wallHp >= state.base.wallMaxHp || state.store.scrap <= 0) {
    updateIdle(state, survivor, dt);
    return;
  }

  if (
    (survivor.activity !== 'to-build' && survivor.activity !== 'building') ||
    !survivor.workSite
  ) {
    startActivity(survivor, 'to-build', jobPost(state, survivor, 'builder'));
  }
  if (survivor.activity === 'to-build') {
    if (moveTo(state, survivor, survivor.workSite!, dt, 6)) {
      survivor.activity = 'building';
      resetNavigation(survivor.navigation);
    }
    return;
  }

  const wanted = CONFIG.jobs.repairHpPerSec * dt;
  const affordable = Math.min(wanted, state.store.scrap / CONFIG.base.repairScrapPerHp);
  if (affordable <= 0) return;
  state.base.wallHp = Math.min(state.base.wallMaxHp, state.base.wallHp + affordable);
  state.store.scrap = Math.max(
    0,
    state.store.scrap - affordable * CONFIG.base.repairScrapPerHp,
  );
}

function updateGuard(
  state: GameState,
  survivor: Survivor,
  dt: number,
  guardClaims: Map<number, number>,
): void {
  const target = nearestGuardTarget(state, survivor, guardClaims);
  if (target) {
    guardClaims.set(target.id, (guardClaims.get(target.id) ?? 0) + 1);
  }
  survivor.targetThreatId = target?.id ?? null;
  const desiredPost = target
    ? guardResponsePost(state, survivor, target)
    : jobPost(state, survivor, 'guard');
  const shouldReposition =
    !survivor.workSite ||
    dist(survivor.workSite, desiredPost) >= CONFIG.jobs.guardRepositionDistance;
  if (
    (survivor.activity !== 'to-guard' && survivor.activity !== 'guarding') ||
    shouldReposition
  ) {
    startActivity(survivor, 'to-guard', desiredPost);
    survivor.targetThreatId = target?.id ?? null;
  }
  if (survivor.activity === 'to-guard') {
    if (moveTo(state, survivor, survivor.workSite!, dt, 6)) {
      survivor.activity = 'guarding';
      survivor.attackTimer = Math.max(
        survivor.attackTimer,
        (survivor.id * 0.173) % CONFIG.jobs.guardAttackCooldown,
      );
      resetNavigation(survivor.navigation);
    }
    // Walking away abandons the swing rather than banking it.
    survivor.attackPending = false;
    return;
  }

  if (!target) {
    survivor.attackTimer = 0;
    // Losing the target abandons the swing too. Leaving this set would let the
    // next engagement's first loop pass claim it as landed, which is a free hit
    // with no telegraph in front of it.
    survivor.attackPending = false;
    return;
  }
  const cooldown = CONFIG.jobs.guardAttackCooldown;
  const windup = CONFIG.jobs.guardAttackWindup;
  let attacks = 0;
  let landed = 0;
  while (
    survivor.attackTimer <= 0 &&
    attacks < CONFIG.combat.maxAttackEventsPerUpdate &&
    target.hp > 0
  ) {
    // A new swing begins, so any swing still in flight has certainly landed by
    // now. Counting them keeps damage per second identical under fast-forward,
    // where a single update can start several.
    if (survivor.attackPending) landed++;
    survivor.attackTimer += cooldown;
    survivor.attackPending = true;
    attacks++;
  }
  // The hit lands when the telegraph has run, not when the swing began.
  if (survivor.attackPending && cooldown - survivor.attackTimer >= windup) {
    survivor.attackPending = false;
    landed++;
  }
  if (landed > 0) {
    target.hp -= landed * CONFIG.jobs.guardDps * cooldown;
    target.hurtTimer = CONFIG.animation.hitStaggerSeconds;
  }
}

function updateIdle(state: GameState, survivor: Survivor, dt: number): void {
  const spot = homeSpot(state, survivor);
  if (survivor.activity !== 'idle' || !survivor.workSite) {
    startActivity(survivor, 'idle', spot);
  }
  moveTo(state, survivor, survivor.workSite ?? spot, dt, 6);
}

function moveTo(
  state: GameState,
  survivor: Survivor,
  target: Vec,
  dt: number,
  arriveRadius: number,
): boolean {
  return (
    navigate(
      state.tiles,
      survivor.pos,
      survivor.navigation,
      target,
      CONFIG.jobs.survivorWorkSpeed,
      dt,
      CONFIG.navigation.survivorRadius,
      survivor.flies,
      arriveRadius,
    ) === 'arrived'
  );
}

function startActivity(
  survivor: Survivor,
  activity: SurvivorActivity,
  workSite: Vec | null,
): void {
  const siteChanged =
    survivor.workSite?.x !== workSite?.x || survivor.workSite?.y !== workSite?.y;
  if (survivor.activity !== activity || siteChanged) resetNavigation(survivor.navigation);
  survivor.activity = activity;
  survivor.activityTimer = 0;
  survivor.workSite = workSite;
  if (activity !== 'guarding') survivor.targetThreatId = null;
}

function activityMatchesJob(activity: SurvivorActivity, job: JobId): boolean {
  if (activity === 'idle') return true;
  if (job === 'forager') return activity === 'to-forage' || activity === 'foraging';
  if (job === 'builder') return activity === 'to-build' || activity === 'building';
  return activity === 'to-guard' || activity === 'guarding';
}

function depositFood(state: GameState, survivor: Survivor): void {
  if (survivor.carriedFood <= 0) return;
  state.store.food += survivor.carriedFood;
  survivor.carriedFood = 0;
}

function nearestDanger(state: GameState, survivor: Survivor): Threat | null {
  const range = CONFIG.jobs.dangerRangeTiles * CONFIG.tile;
  let nearest: Threat | null = null;
  let best = range;
  for (const threat of state.threats) {
    if (threat.hp <= 0) continue;
    const distance = dist(survivor.pos, threat.pos);
    if (distance >= best) continue;
    best = distance;
    nearest = threat;
  }
  return nearest;
}

function nearestGuardTarget(
  state: GameState,
  survivor: Survivor,
  guardClaims: Map<number, number>,
): Threat | null {
  const rangeFromBase = CONFIG.base.radiusTiles * CONFIG.tile + CONFIG.threats.guardReach;
  let selected: Threat | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const threat of state.threats) {
    if (threat.hp <= 0 || dist(threat.pos, state.base.pos) > rangeFromBase) continue;
    const claims = guardClaims.get(threat.id) ?? 0;
    const score =
      dist(threat.pos, state.base.pos) +
      claims * CONFIG.jobs.guardClaimPenalty +
      (threat.kind.tactic === 'siege' ? -24 : 0) +
      (survivor.targetThreatId === threat.id ? -32 : 0);
    if (score >= bestScore) continue;
    bestScore = score;
    selected = threat;
  }
  return selected;
}

function homeSpot(state: GameState, survivor: Survivor): Vec {
  const ring = CONFIG.base.radiusTiles * CONFIG.tile * 0.45;
  const angle = survivor.id * GOLDEN_ANGLE;
  return {
    x: state.base.pos.x + Math.cos(angle) * ring,
    y: state.base.pos.y + Math.sin(angle) * ring,
  };
}

function jobPost(state: GameState, survivor: Survivor, job: 'builder' | 'guard'): Vec {
  const angle = survivor.id * GOLDEN_ANGLE + (job === 'guard' ? 0.55 : 0);
  const radius = CONFIG.base.radiusTiles * CONFIG.tile * (job === 'guard' ? 0.78 : 0.84);
  return {
    x: state.base.pos.x + Math.cos(angle) * radius,
    y: state.base.pos.y + Math.sin(angle) * radius,
  };
}

function guardResponsePost(state: GameState, survivor: Survivor, threat: Threat): Vec {
  const rawAngle = Math.atan2(
    threat.pos.y - state.base.pos.y,
    threat.pos.x - state.base.pos.x,
  );
  const sectorSize = (Math.PI * 2) / CONFIG.jobs.guardResponseSectors;
  const sectorAngle = Math.round(rawAngle / sectorSize) * sectorSize;
  const laneOffset = ((survivor.id % 3) - 1) * 0.08;
  const radius = CONFIG.base.radiusTiles * CONFIG.tile * 0.78;
  const angle = sectorAngle + laneOffset;
  return {
    x: state.base.pos.x + Math.cos(angle) * radius,
    y: state.base.pos.y + Math.sin(angle) * radius,
  };
}

function forageSite(state: GameState, survivor: Survivor): Vec | null {
  const reachable = buildReachableMask(state.tiles, state.base.pos, survivor.flies);
  const minDistance = CONFIG.jobs.forageMinTiles * CONFIG.tile;
  const maxDistance = CONFIG.jobs.forageMaxTiles * CONFIG.tile;
  const fraction = ((Math.imul(survivor.id, 2654435761) >>> 0) % 1000) / 999;
  const desiredDistance = minDistance + (maxDistance - minDistance) * fraction;
  const angle = survivor.id * GOLDEN_ANGLE;
  const desired = {
    x: state.base.pos.x + Math.cos(angle) * desiredDistance,
    y: state.base.pos.y + Math.sin(angle) * desiredDistance,
  };

  let bestIndex = -1;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let index = 0; index < state.tiles.length; index++) {
    if (!reachable[index] || !isTileTraversable(state.tiles[index]!)) continue;
    const tx = index % CONFIG.mapW;
    const ty = Math.floor(index / CONFIG.mapW);
    const pos = tileCenter(tx, ty);
    const fromBase = dist(pos, state.base.pos);
    if (fromBase < minDistance || fromBase > maxDistance) continue;
    const treeEdge =
      tileIs(state, tx + 1, ty, Tile.Tree) ||
      tileIs(state, tx - 1, ty, Tile.Tree) ||
      tileIs(state, tx, ty + 1, Tile.Tree) ||
      tileIs(state, tx, ty - 1, Tile.Tree);
    const dx = pos.x - desired.x;
    const dy = pos.y - desired.y;
    const score = dx * dx + dy * dy + (treeEdge ? 0 : CONFIG.tile * CONFIG.tile * 100);
    if (score >= bestScore) continue;
    bestScore = score;
    bestIndex = index;
  }
  if (bestIndex >= 0) {
    return tileCenter(bestIndex % CONFIG.mapW, Math.floor(bestIndex / CONFIG.mapW));
  }
  const fallback = findReachableOpenNear(state.tiles, desired, reachable, survivor.flies);
  return isTileTraversable(
    state.tiles[
      Math.floor(fallback.y / CONFIG.tile) * CONFIG.mapW +
        Math.floor(fallback.x / CONFIG.tile)
    ]!,
  )
    ? fallback
    : null;
}

function tileIs(
  state: GameState,
  tx: number,
  ty: number,
  expected: number,
): boolean {
  if (tx < 0 || ty < 0 || tx >= CONFIG.mapW || ty >= CONFIG.mapH) return false;
  return state.tiles[ty * CONFIG.mapW + tx] === expected;
}
