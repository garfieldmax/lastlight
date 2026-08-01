import { getMode, type ThreatKind } from '../../content/modes';
import type { Vec } from '../../core/math';
import { dist } from '../../core/math';
import { Rng } from '../../core/rng';
import { CONFIG } from '../config';
import {
  buildReachableMask,
  createNavigationState,
  findReachableOpenNear,
  navigate,
} from '../navigation';
import { pushLog } from '../state';
import type { GameState, Player, Survivor, Threat } from '../types';
import { damagePlayer } from './player';

/** The chosen sub-threat is the bulk of every wave; the others season it. */
function waveComposition(state: GameState): ThreatKind[] {
  const mode = getMode(state.setup.mode);
  const chosen = mode.threats.find((t) => t.id === state.setup.threatId) ?? mode.threats[0]!;
  const pool: ThreatKind[] = [chosen, chosen, chosen];
  for (const t of mode.threats) if (t.id !== chosen.id) pool.push(t);
  return pool;
}

export function spawnWave(state: GameState, count: number): void {
  const rng = new Rng(state.runtime.threatRngState);
  const pool = waveComposition(state);
  const reachable = buildReachableMask(state.tiles, state.base.pos);
  for (let i = 0; i < count; i++) {
    spawnThreat(state, rng.pick(pool), reachable, rng);
  }
  state.runtime.threatRngState = rng.snapshot();
}

function spawnThreat(
  state: GameState,
  kind: ThreatKind,
  reachable: Uint8Array,
  rng: Rng,
): void {
  const w = CONFIG.mapW * CONFIG.tile;
  const h = CONFIG.mapH * CONFIG.tile;
  const edge = rng.int(0, 4);
  let pos: Vec;
  if (edge === 0) pos = { x: rng.range(0, w), y: 20 };
  else if (edge === 1) pos = { x: rng.range(0, w), y: h - 20 };
  else if (edge === 2) pos = { x: 20, y: rng.range(0, h) };
  else pos = { x: w - 20, y: rng.range(0, h) };

  state.threats.push({
    id: state.nextId++,
    kind,
    pos: findReachableOpenNear(state.tiles, pos, reachable),
    hp: kind.hp,
    attackTimer: 0,
    attackPending: false,
    attackTargetKind: null,
    attackTargetId: null,
    attackImpactSerial: 0,
    hurtTimer: 0,
    navigation: createNavigationState(),
  });
}

export function updateThreats(state: GameState, dt: number): void {
  const baseRadius = CONFIG.base.radiusTiles * CONFIG.tile;

  for (const t of state.threats) {
    if (t.hp <= 0) continue;
    t.hurtTimer = Math.max(0, t.hurtTimer - dt);

    let target = pickTarget(state, t);
    if (t.attackPending) {
      const locked = lockedAttackTarget(state, t);
      if (locked) target = locked;
      else clearPendingAttack(t);
    }
    const d = dist(t.pos, target.pos);
    const toBase = dist(t.pos, state.base.pos);

    if (target.kind === 'wall') {
      // The perimeter itself is the wall: walk up to it, then hit it.
      const inRange = toBase <= baseRadius;
      if (!inRange && !t.attackPending) {
        stepToPerimeter(state, t, dt, baseRadius);
      }
      updateAttack(state, t, target, inRange, dt);
    } else {
      const inRange = d <= t.kind.attackRange;
      if (!inRange && !t.attackPending) {
        step(state, t, engagementPoint(t, target.pos), dt, true);
      }
      updateAttack(state, t, target, inRange, dt);
    }
  }

  state.threats = state.threats.filter((t) => t.hp > 0);
}

interface Target {
  kind: 'player' | 'wall' | 'survivor';
  pos: Vec;
  player?: Player;
  survivor?: Survivor;
}

function pickTarget(state: GameState, t: Threat): Target {
  const baseRadius = CONFIG.base.radiusTiles * CONFIG.tile;
  const wallDown = state.base.wallHp <= 0;
  const aggro =
    wallDown && t.kind.tactic === 'siege'
      ? Number.POSITIVE_INFINITY
      : t.kind.aggroTiles * CONFIG.tile;
  /** Anything behind an intact perimeter cannot be attacked directly. */
  const exposed = (pos: Vec): boolean => wallDown || dist(pos, state.base.pos) > baseRadius;

  if (t.kind.tactic !== 'siege' || wallDown) {
    let bestSurvivor: Survivor | null = null;
    let survivorDistance = aggro;
    for (const survivor of state.survivors) {
      if (survivor.status === 'waiting' || !exposed(survivor.pos)) continue;
      const distance = dist(t.pos, survivor.pos);
      if (distance < survivorDistance) {
        survivorDistance = distance;
        bestSurvivor = survivor;
      }
    }
    let bestPlayer: Player | null = null;
    let playerDistance = aggro;
    for (const player of state.players) {
      if (player.hp <= 0 || !exposed(player.pos)) continue;
      const distance = dist(t.pos, player.pos);
      if (distance <= playerDistance) {
        playerDistance = distance;
        bestPlayer = player;
      }
    }
    if (t.kind.tactic === 'hunter' && bestSurvivor) {
      return { kind: 'survivor', pos: bestSurvivor.pos, survivor: bestSurvivor };
    }
    if (bestPlayer && playerDistance <= survivorDistance) {
      return { kind: 'player', pos: bestPlayer.pos, player: bestPlayer };
    }
    if (bestSurvivor) {
      return { kind: 'survivor', pos: bestSurvivor.pos, survivor: bestSurvivor };
    }
  }

  return { kind: 'wall', pos: state.base.pos };
}

function engagementPoint(threat: Threat, target: Vec): Vec {
  if (threat.kind.tactic !== 'swarm') return target;
  const angle = threat.id * 2.39996;
  return {
    x: target.x + Math.cos(angle) * CONFIG.threats.swarmSpacing,
    y: target.y + Math.sin(angle) * CONFIG.threats.swarmSpacing,
  };
}

function updateAttack(
  state: GameState,
  threat: Threat,
  target: Target,
  inRange: boolean,
  dt: number,
): void {
  threat.attackTimer -= dt;
  let events = 0;
  while (events < CONFIG.combat.maxAttackEventsPerUpdate) {
    if (threat.attackPending) {
      if (threat.attackTimer > CONFIG.threats.attackCooldown) return;
      threat.attackImpactSerial++;
      clearPendingAttack(threat);
      if (inRange) {
        if (target.kind === 'wall') {
          if (state.base.wallHp > 0) {
            state.base.wallHp = Math.max(0, state.base.wallHp - threat.kind.damage);
            if (state.base.wallHp === 0) pushLog(state, 'The wall is breached!', 'bad');
          }
        } else if (target.kind === 'player') {
          if (target.player) damagePlayer(state, target.player, threat.kind.damage);
        } else if (target.survivor && target.survivor.hp > 0) {
          target.survivor.hp -= threat.kind.damage;
          if (target.survivor.hp <= 0) {
            pushLog(state, `${target.survivor.name} was killed.`, 'bad');
          }
        }
      }
      events++;
      continue;
    }
    if (threat.attackTimer > 0) return;
    if (!inRange) {
      // Cooldowns may expire while pursuing, but missed time must not bank a
      // burst of attacks for the next target.
      threat.attackTimer = 0;
      return;
    }
    threat.attackPending = true;
    threat.attackTargetKind = target.kind;
    threat.attackTargetId = target.player?.id ?? target.survivor?.id ?? null;
    threat.attackTimer += CONFIG.threats.attackCooldown + threat.kind.attackWindup;
  }
}

function lockedAttackTarget(state: GameState, threat: Threat): Target | null {
  if (threat.attackTargetKind === 'wall') return { kind: 'wall', pos: state.base.pos };
  if (threat.attackTargetKind === 'player' && typeof threat.attackTargetId === 'string') {
    const player =
      state.players.find(
        (candidate) => candidate.id === threat.attackTargetId && candidate.hp > 0,
      ) ?? null;
    if (player) return { kind: 'player', pos: player.pos, player };
  }
  if (threat.attackTargetKind === 'survivor' && threat.attackTargetId !== null) {
    const survivor =
      state.survivors.find(
        (candidate) => candidate.id === threat.attackTargetId && candidate.hp > 0,
      ) ?? null;
    if (survivor) return { kind: 'survivor', pos: survivor.pos, survivor };
  }
  return null;
}

function clearPendingAttack(threat: Threat): void {
  threat.attackPending = false;
  threat.attackTargetKind = null;
  threat.attackTargetId = null;
}

function stepToPerimeter(
  state: GameState,
  threat: Threat,
  dt: number,
  baseRadius: number,
): void {
  const dx = threat.pos.x - state.base.pos.x;
  const dy = threat.pos.y - state.base.pos.y;
  const length = Math.hypot(dx, dy) || 1;
  const target = {
    x: state.base.pos.x + (dx / length) * baseRadius,
    y: state.base.pos.y + (dy / length) * baseRadius,
  };
  step(state, threat, target, dt, false, 0.25);

  // A* and collision operate on the tile grid; the wall is abstract. Keep the
  // centre on the mathematical perimeter even under a very large time step.
  if (state.base.wallHp <= 0) return;
  const afterX = threat.pos.x - state.base.pos.x;
  const afterY = threat.pos.y - state.base.pos.y;
  const afterDistance = Math.hypot(afterX, afterY);
  if (afterDistance >= baseRadius) return;
  if (afterDistance < 0.0001) {
    threat.pos = target;
    return;
  }
  const scale = baseRadius / Math.max(afterDistance, 0.0001);
  threat.pos.x = state.base.pos.x + afterX * scale;
  threat.pos.y = state.base.pos.y + afterY * scale;
}

function step(
  state: GameState,
  t: Threat,
  target: Vec,
  dt: number,
  pursuingPerson = false,
  arriveRadius = CONFIG.navigation.waypointRadius,
): void {
  const speed =
    pursuingPerson && t.kind.tactic === 'hunter'
      ? t.kind.speed * CONFIG.threats.hunterPursuitMultiplier
      : t.kind.speed;
  navigate(
    state.tiles,
    t.pos,
    t.navigation,
    target,
    speed,
    dt,
    CONFIG.navigation.threatRadius,
    false,
    arriveRadius,
  );
}
