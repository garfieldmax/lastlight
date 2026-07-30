import { getMode, type ThreatKind } from '../../content/modes';
import type { Vec } from '../../core/math';
import { dist } from '../../core/math';
import { Rng } from '../../core/rng';
import { CONFIG } from '../config';
import { pushLog } from '../state';
import type { GameState, Survivor, Threat } from '../types';
import { findOpenNear, moveWithCollision } from '../world';
import { damagePlayer } from './player';
import { guardDamage } from './survivors';

const THREAT_RADIUS = 9;
const rng = new Rng(0xbeef);

/** The chosen sub-threat is the bulk of every wave; the others season it. */
function waveComposition(state: GameState): ThreatKind[] {
  const mode = getMode(state.setup.mode);
  const chosen = mode.threats.find((t) => t.id === state.setup.threatId) ?? mode.threats[0]!;
  const pool: ThreatKind[] = [chosen, chosen, chosen];
  for (const t of mode.threats) if (t.id !== chosen.id) pool.push(t);
  return pool;
}

export function spawnWave(state: GameState, count: number): void {
  const pool = waveComposition(state);
  for (let i = 0; i < count; i++) {
    spawnThreat(state, rng.pick(pool));
  }
}

function spawnThreat(state: GameState, kind: ThreatKind): void {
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
    pos: findOpenNear(state.tiles, pos),
    hp: kind.hp,
    attackTimer: 0,
    hurtTimer: 0,
  });
}

export function updateThreats(state: GameState, dt: number): void {
  const guardDps = guardDamage(state);
  const baseRadius = CONFIG.base.radiusTiles * CONFIG.tile;
  const wallDown = state.base.wallHp <= 0;

  for (const t of state.threats) {
    t.attackTimer = Math.max(0, t.attackTimer - dt);
    t.hurtTimer = Math.max(0, t.hurtTimer - dt);

    const target = pickTarget(state, t);
    const d = dist(t.pos, target.pos);
    const toBase = dist(t.pos, state.base.pos);

    // Guards shoot anything at or inside the perimeter.
    if (guardDps > 0 && toBase <= baseRadius + CONFIG.threats.guardReach) {
      t.hp -= guardDps * dt;
    }

    if (target.kind === 'wall') {
      // The perimeter itself is the wall: walk up to it, then hit it.
      if (toBase > baseRadius) {
        step(state, t, target.pos, dt);
      } else if (t.attackTimer <= 0) {
        t.attackTimer = CONFIG.threats.attackCooldown;
        if (!wallDown) {
          state.base.wallHp = Math.max(0, state.base.wallHp - t.kind.damage);
          if (state.base.wallHp === 0) pushLog(state, 'The wall is breached!', 'bad');
        }
      }
    } else {
      if (d > 26) {
        step(state, t, target.pos, dt);
      } else if (t.attackTimer <= 0) {
        t.attackTimer = CONFIG.threats.attackCooldown;
        if (target.kind === 'player') {
          damagePlayer(state, t.kind.damage);
        } else if (target.survivor) {
          target.survivor.hp -= t.kind.damage;
          if (target.survivor.hp <= 0) {
            pushLog(state, `${target.survivor.name} was killed.`, 'bad');
          }
        }
      }
    }
  }

  state.threats = state.threats.filter((t) => t.hp > 0);
}

interface Target {
  kind: 'player' | 'wall' | 'survivor';
  pos: Vec;
  survivor?: Survivor;
}

function pickTarget(state: GameState, t: Threat): Target {
  const aggro = t.kind.aggroTiles * CONFIG.tile;
  const baseRadius = CONFIG.base.radiusTiles * CONFIG.tile;
  const wallDown = state.base.wallHp <= 0;
  /** Anything behind an intact perimeter cannot be attacked directly. */
  const exposed = (pos: Vec): boolean => wallDown || dist(pos, state.base.pos) > baseRadius;

  if (!t.kind.siege) {
    if (dist(t.pos, state.player.pos) <= aggro && exposed(state.player.pos)) {
      return { kind: 'player', pos: state.player.pos };
    }
    // Escorted survivors are easy prey.
    let bestSurvivor: Survivor | null = null;
    let bestD = aggro;
    for (const s of state.survivors) {
      if (s.status === 'waiting') continue;
      if (!exposed(s.pos)) continue;
      const d = dist(t.pos, s.pos);
      if (d < bestD) {
        bestD = d;
        bestSurvivor = s;
      }
    }
    if (bestSurvivor) return { kind: 'survivor', pos: bestSurvivor.pos, survivor: bestSurvivor };
  }

  return { kind: 'wall', pos: state.base.pos };
}

/**
 * No pathfinding yet — greedy steering with a sidestep when blocked. Good
 * enough for open village streets; a real grid path is on the list.
 */
function step(state: GameState, t: Threat, target: Vec, dt: number): void {
  const speed = t.kind.speed;
  const dx = target.x - t.pos.x;
  const dy = target.y - t.pos.y;
  const len = Math.hypot(dx, dy) || 1;
  const before = { x: t.pos.x, y: t.pos.y };
  moveWithCollision(state.tiles, t.pos, (dx / len) * speed * dt, (dy / len) * speed * dt, THREAT_RADIUS);

  const moved = Math.hypot(t.pos.x - before.x, t.pos.y - before.y);
  if (moved < speed * dt * 0.35) {
    // Slide perpendicular to unstick from a wall corner.
    const sign = (t.id % 2 === 0 ? 1 : -1);
    moveWithCollision(
      state.tiles,
      t.pos,
      (-dy / len) * speed * dt * sign,
      (dx / len) * speed * dt * sign,
      THREAT_RADIUS,
    );
  }
}
