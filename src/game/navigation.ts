import type { Vec } from '../core/math';
import { CONFIG } from './config';
import type { NavigationState } from './types';
import { isTileTraversable, moveWithCollision, tileCenter } from './world';

const NEIGHBOURS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

export function createNavigationState(): NavigationState {
  return {
    path: [],
    cursor: 0,
    goalIndex: null,
    repathIn: 0,
    stuckFor: 0,
  };
}

export function resetNavigation(nav: NavigationState): void {
  nav.path.length = 0;
  nav.cursor = 0;
  nav.goalIndex = null;
  nav.repathIn = 0;
  nav.stuckFor = 0;
}

function indexAtPixel(pos: Vec): number {
  const tx = Math.max(0, Math.min(CONFIG.mapW - 1, Math.floor(pos.x / CONFIG.tile)));
  const ty = Math.max(0, Math.min(CONFIG.mapH - 1, Math.floor(pos.y / CONFIG.tile)));
  return ty * CONFIG.mapW + tx;
}

function nearestTraversableIndex(
  tiles: Uint8Array,
  from: number,
  flying: boolean,
  allowed?: Uint8Array,
): number {
  const cx = from % CONFIG.mapW;
  const cy = Math.floor(from / CONFIG.mapW);
  const maxRing = Math.max(CONFIG.mapW, CONFIG.mapH);
  for (let ring = 0; ring <= maxRing; ring++) {
    for (let dy = -ring; dy <= ring; dy++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        const tx = cx + dx;
        const ty = cy + dy;
        if (tx < 0 || ty < 0 || tx >= CONFIG.mapW || ty >= CONFIG.mapH) continue;
        const index = ty * CONFIG.mapW + tx;
        if (allowed && !allowed[index]) continue;
        if (isTileTraversable(tiles[index]!, flying)) return index;
      }
    }
  }
  return -1;
}

/**
 * Four-way grid A*. Four directions match generation reachability and avoid
 * diagonal corner cutting through buildings.
 */
export function findPath(
  tiles: Uint8Array,
  from: Vec,
  to: Vec,
  flying = false,
): number[] {
  const start = nearestTraversableIndex(tiles, indexAtPixel(from), flying);
  const goal = nearestTraversableIndex(tiles, indexAtPixel(to), flying);
  if (start < 0 || goal < 0) return [];
  if (start === goal) return [start];

  const count = tiles.length;
  const g = new Float64Array(count);
  g.fill(Number.POSITIVE_INFINITY);
  const cameFrom = new Int32Array(count);
  cameFrom.fill(-1);
  const closed = new Uint8Array(count);
  const heap: number[] = [];

  const heuristic = (index: number): number => {
    const x = index % CONFIG.mapW;
    const y = Math.floor(index / CONFIG.mapW);
    const gx = goal % CONFIG.mapW;
    const gy = Math.floor(goal / CONFIG.mapW);
    return Math.abs(x - gx) + Math.abs(y - gy);
  };
  const score = (index: number): number => g[index]! + heuristic(index);
  const push = (index: number): void => {
    heap.push(index);
    let at = heap.length - 1;
    while (at > 0) {
      const parent = Math.floor((at - 1) / 2);
      if (score(heap[parent]!) <= score(heap[at]!)) break;
      [heap[parent], heap[at]] = [heap[at]!, heap[parent]!];
      at = parent;
    }
  };
  const pop = (): number => {
    const first = heap[0]!;
    const last = heap.pop()!;
    if (heap.length === 0) return first;
    heap[0] = last;
    let at = 0;
    while (true) {
      const left = at * 2 + 1;
      const right = left + 1;
      let best = at;
      if (left < heap.length && score(heap[left]!) < score(heap[best]!)) best = left;
      if (right < heap.length && score(heap[right]!) < score(heap[best]!)) best = right;
      if (best === at) break;
      [heap[best], heap[at]] = [heap[at]!, heap[best]!];
      at = best;
    }
    return first;
  };

  g[start] = 0;
  push(start);
  while (heap.length > 0) {
    const current = pop();
    if (closed[current]) continue;
    if (current === goal) {
      const path: number[] = [];
      for (let at = goal; at >= 0; at = cameFrom[at]!) path.push(at);
      path.reverse();
      return path;
    }
    closed[current] = 1;
    const x = current % CONFIG.mapW;
    const y = Math.floor(current / CONFIG.mapW);
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= CONFIG.mapW || ny >= CONFIG.mapH) continue;
      const next = ny * CONFIG.mapW + nx;
      if (closed[next] || !isTileTraversable(tiles[next]!, flying)) continue;
      const candidate = g[current]! + 1;
      if (candidate >= g[next]!) continue;
      cameFrom[next] = current;
      g[next] = candidate;
      push(next);
    }
  }
  return [];
}

export function buildReachableMask(
  tiles: Uint8Array,
  from: Vec,
  flying = false,
): Uint8Array {
  const seen = new Uint8Array(tiles.length);
  const start = nearestTraversableIndex(tiles, indexAtPixel(from), flying);
  if (start < 0) return seen;
  const stack = [start];
  seen[start] = 1;
  while (stack.length > 0) {
    const current = stack.pop()!;
    const x = current % CONFIG.mapW;
    const y = Math.floor(current / CONFIG.mapW);
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= CONFIG.mapW || ny >= CONFIG.mapH) continue;
      const next = ny * CONFIG.mapW + nx;
      if (seen[next] || !isTileTraversable(tiles[next]!, flying)) continue;
      seen[next] = 1;
      stack.push(next);
    }
  }
  return seen;
}

export function findReachableOpenNear(
  tiles: Uint8Array,
  pos: Vec,
  reachable: Uint8Array,
  flying = false,
): Vec {
  const desired = indexAtPixel(pos);
  const found = nearestTraversableIndex(tiles, desired, flying, reachable);
  if (found < 0) return pos;
  return tileCenter(found % CONFIG.mapW, Math.floor(found / CONFIG.mapW));
}

export type NavigationStatus = 'moving' | 'arrived' | 'unreachable';

/**
 * Follow a cached path while consuming the movement budget in collision-safe
 * chunks. The target's exact position is used within the final tile.
 */
export function navigate(
  tiles: Uint8Array,
  pos: Vec,
  nav: NavigationState,
  target: Vec,
  speed: number,
  dt: number,
  radius: number,
  flying = false,
  arriveRadius = CONFIG.navigation.waypointRadius,
): NavigationStatus {
  const dxGoal = target.x - pos.x;
  const dyGoal = target.y - pos.y;
  if (Math.hypot(dxGoal, dyGoal) <= arriveRadius) {
    nav.stuckFor = 0;
    return 'arrived';
  }

  nav.repathIn = Math.max(0, nav.repathIn - dt);
  const goalIndex = nearestTraversableIndex(tiles, indexAtPixel(target), flying);
  if (goalIndex < 0) return 'unreachable';
  const goalChanged = nav.goalIndex !== goalIndex;
  const routeSpent = nav.cursor >= nav.path.length;
  const shouldRepath =
    goalChanged ||
    (nav.path.length === 0 && nav.repathIn <= 0) ||
    (routeSpent && indexAtPixel(pos) !== goalIndex) ||
    nav.stuckFor >= CONFIG.navigation.stuckSeconds;
  if (shouldRepath) {
    nav.path = findPath(tiles, pos, target, flying);
    nav.cursor = nav.path.length > 1 ? 1 : nav.path.length;
    nav.goalIndex = goalIndex;
    nav.repathIn = CONFIG.navigation.repathSeconds;
    nav.stuckFor = 0;
    if (nav.path.length === 0) return 'unreachable';
  }

  let remaining = speed * dt;
  let movedTotal = 0;
  let iterations = 0;
  while (remaining > 0.001 && iterations++ < 256) {
    let waypoint = target;
    if (nav.cursor < nav.path.length) {
      const index = nav.path[nav.cursor]!;
      waypoint = tileCenter(index % CONFIG.mapW, Math.floor(index / CONFIG.mapW));
    }
    const dx = waypoint.x - pos.x;
    const dy = waypoint.y - pos.y;
    const distance = Math.hypot(dx, dy);
    if (distance <= CONFIG.navigation.waypointRadius) {
      if (nav.cursor < nav.path.length) {
        nav.cursor++;
        continue;
      }
      break;
    }

    const amount = Math.min(remaining, distance, CONFIG.navigation.maxMoveStep);
    const beforeX = pos.x;
    const beforeY = pos.y;
    moveWithCollision(
      tiles,
      pos,
      (dx / distance) * amount,
      (dy / distance) * amount,
      radius,
      flying,
    );
    const moved = Math.hypot(pos.x - beforeX, pos.y - beforeY);
    movedTotal += moved;
    remaining -= amount;
    if (moved < amount * 0.25) break;
  }

  if (movedTotal < Math.min(1, speed * dt * 0.2)) nav.stuckFor += dt;
  else nav.stuckFor = 0;
  return Math.hypot(target.x - pos.x, target.y - pos.y) <= arriveRadius
    ? 'arrived'
    : 'moving';
}
