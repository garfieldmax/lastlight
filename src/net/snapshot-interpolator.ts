import type { Vec } from '../core/math';
import type { GameState, Player, Survivor, Threat } from '../game/types';

const EXPECTED_SNAPSHOT_MS = 50;
const MIN_SEGMENT_MS = 30;
const MAX_SEGMENT_MS = 100;
const RESET_AFTER_MS = 250;

interface SnapshotFrame {
  state: GameState;
  receivedAt: number;
  players: Map<string, Player>;
  survivors: Map<number, Survivor>;
  threats: Map<number, Threat>;
}

/**
 * Keeps rendering one authoritative snapshot behind the server. The simulation
 * still runs at 20 Hz, but visible transforms advance between snapshots on
 * every requestAnimationFrame instead of jumping 20 times per second.
 */
export class SnapshotInterpolator {
  private previous: SnapshotFrame | null = null;
  private current: SnapshotFrame | null = null;

  push(state: GameState, receivedAt = performance.now()): void {
    const next = frame(state, receivedAt);
    if (
      !this.current ||
      this.current.state.id !== state.id ||
      receivedAt - this.current.receivedAt > RESET_AFTER_MS
    ) {
      this.previous = null;
      this.current = next;
      return;
    }
    this.previous = this.current;
    this.current = next;
  }

  sample(now = performance.now()): GameState | null {
    if (!this.current) return null;
    if (!this.previous) return this.current.state;

    const interval = clamp(
      this.current.receivedAt - this.previous.receivedAt || EXPECTED_SNAPSHOT_MS,
      MIN_SEGMENT_MS,
      MAX_SEGMENT_MS,
    );
    const alpha = clamp((now - this.current.receivedAt) / interval, 0, 1);
    if (alpha >= 1) return this.current.state;
    return interpolate(this.previous, this.current, alpha);
  }
}

function frame(state: GameState, receivedAt: number): SnapshotFrame {
  return {
    state,
    receivedAt,
    players: new Map(state.players.map((player) => [player.id, player])),
    survivors: new Map(state.survivors.map((survivor) => [survivor.id, survivor])),
    threats: new Map(state.threats.map((threat) => [threat.id, threat])),
  };
}

function interpolate(previous: SnapshotFrame, current: SnapshotFrame, alpha: number): GameState {
  const latest = current.state;
  return {
    ...latest,
    elapsed: mix(previous.state.elapsed, latest.elapsed, alpha),
    prepRemaining: mix(previous.state.prepRemaining, latest.prepRemaining, alpha),
    dayProgress: mixCycle(previous.state.dayProgress, latest.dayProgress, alpha),
    players: latest.players.map((player) =>
      interpolatePlayer(previous.players.get(player.id), player, alpha),
    ),
    survivors: latest.survivors.map((survivor) =>
      interpolateSurvivor(previous.survivors.get(survivor.id), survivor, alpha),
    ),
    threats: latest.threats.map((threat) =>
      interpolateThreat(previous.threats.get(threat.id), threat, alpha),
    ),
  };
}

function interpolatePlayer(before: Player | undefined, latest: Player, alpha: number): Player {
  if (!before) return latest;
  return {
    ...latest,
    pos: mixVec(before.pos, latest.pos, alpha),
    facing: mixDirection(before.facing, latest.facing, alpha),
    attackTimer: mix(before.attackTimer, latest.attackTimer, alpha),
    invulnTimer: mix(before.invulnTimer, latest.invulnTimer, alpha),
    searchProgress: mix(before.searchProgress, latest.searchProgress, alpha),
  };
}

function interpolateSurvivor(
  before: Survivor | undefined,
  latest: Survivor,
  alpha: number,
): Survivor {
  if (!before) return latest;
  return {
    ...latest,
    pos: mixVec(before.pos, latest.pos, alpha),
    activityTimer: mix(before.activityTimer, latest.activityTimer, alpha),
    attackTimer: mix(before.attackTimer, latest.attackTimer, alpha),
  };
}

function interpolateThreat(before: Threat | undefined, latest: Threat, alpha: number): Threat {
  if (!before) return latest;
  return {
    ...latest,
    pos: mixVec(before.pos, latest.pos, alpha),
    attackTimer: mix(before.attackTimer, latest.attackTimer, alpha),
    hurtTimer: mix(before.hurtTimer, latest.hurtTimer, alpha),
  };
}

function mixVec(before: Vec, latest: Vec, alpha: number): Vec {
  return { x: mix(before.x, latest.x, alpha), y: mix(before.y, latest.y, alpha) };
}

function mixDirection(before: Vec, latest: Vec, alpha: number): Vec {
  const blended = mixVec(before, latest, alpha);
  const length = Math.hypot(blended.x, blended.y);
  return length < 0.001 ? latest : { x: blended.x / length, y: blended.y / length };
}

function mixCycle(before: number, latest: number, alpha: number): number {
  let delta = latest - before;
  if (delta > 0.5) delta -= 1;
  else if (delta < -0.5) delta += 1;
  return (before + delta * alpha + 1) % 1;
}

function mix(before: number, latest: number, alpha: number): number {
  return before + (latest - before) * alpha;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
