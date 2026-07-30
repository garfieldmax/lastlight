import type { Location } from '../content/locations';
import type { Vec } from '../core/math';
import { clamp } from '../core/math';
import type { Rng } from '../core/rng';
import { CONFIG } from './config';
import type { Building, Container, Doorway, ResourceId } from './types';
import { Tile } from './types';

export interface WorldGen {
  tiles: Uint8Array;
  buildings: Building[];
  containers: Container[];
  basePos: Vec;
  nextId: number;
}

export function tileAt(tiles: Uint8Array, tx: number, ty: number): number {
  if (tx < 0 || ty < 0 || tx >= CONFIG.mapW || ty >= CONFIG.mapH) return Tile.Water;
  return tiles[ty * CONFIG.mapW + tx]!;
}

export function setTile(tiles: Uint8Array, tx: number, ty: number, v: number): void {
  if (tx < 0 || ty < 0 || tx >= CONFIG.mapW || ty >= CONFIG.mapH) return;
  tiles[ty * CONFIG.mapW + tx] = v;
}

/** Authoritative traversal rule shared by collision, navigation and checks. */
export function isTileTraversable(tile: number, flying = false): boolean {
  if (flying) return tile !== Tile.Wall;
  return tile !== Tile.Tree && tile !== Tile.Water && tile !== Tile.Wall;
}

export function isSolidAtPixel(tiles: Uint8Array, x: number, y: number, flying = false): boolean {
  const tile = tileAt(tiles, Math.floor(x / CONFIG.tile), Math.floor(y / CONFIG.tile));
  return !isTileTraversable(tile, flying);
}

/**
 * Axis-separated move so sliding along a wall feels right instead of sticking.
 * `radius` is the half-width of the entity's collision box.
 */
export function moveWithCollision(
  tiles: Uint8Array,
  pos: Vec,
  dx: number,
  dy: number,
  radius: number,
  flying = false,
): void {
  const limitX = CONFIG.mapW * CONFIG.tile - radius - 1;
  const limitY = CONFIG.mapH * CONFIG.tile - radius - 1;

  if (dx !== 0) {
    const nx = clamp(pos.x + dx, radius + 1, limitX);
    const edge = dx > 0 ? nx + radius : nx - radius;
    if (
      !isSolidAtPixel(tiles, edge, pos.y - radius, flying) &&
      !isSolidAtPixel(tiles, edge, pos.y + radius, flying)
    ) {
      pos.x = nx;
    }
  }
  if (dy !== 0) {
    const ny = clamp(pos.y + dy, radius + 1, limitY);
    const edge = dy > 0 ? ny + radius : ny - radius;
    if (
      !isSolidAtPixel(tiles, pos.x - radius, edge, flying) &&
      !isSolidAtPixel(tiles, pos.x + radius, edge, flying)
    ) {
      pos.y = ny;
    }
  }
}

export function tileCenter(tx: number, ty: number): Vec {
  return { x: (tx + 0.5) * CONFIG.tile, y: (ty + 0.5) * CONFIG.tile };
}

export function generateWorld(loc: Location, rng: Rng): WorldGen {
  const { mapW, mapH } = CONFIG;
  const tiles = new Uint8Array(mapW * mapH).fill(Tile.Grass);

  // Roads: a cross through the middle plus a couple of side streets, so the
  // map reads as a settlement rather than noise.
  const midX = Math.floor(mapW / 2);
  const midY = Math.floor(mapH / 2);
  carveRoad(tiles, 0, midY, mapW, 3, 'h');
  carveRoad(tiles, midX, 0, mapH, 3, 'v');
  carveRoad(tiles, 0, Math.floor(mapH * 0.22), mapW, 2, 'h');
  carveRoad(tiles, 0, Math.floor(mapH * 0.78), mapW, 2, 'h');
  carveRoad(tiles, Math.floor(mapW * 0.24), 0, mapH, 2, 'v');
  carveRoad(tiles, Math.floor(mapW * 0.76), 0, mapH, 2, 'v');

  // Ponds, before anything else claims the ground.
  carvePonds(tiles, rng, midX, midY);

  // Trees on open ground.
  for (let i = 0; i < tiles.length; i++) {
    if (tiles[i] === Tile.Grass && rng.chance(loc.treeDensity)) tiles[i] = Tile.Tree;
  }

  // Buildings.
  const buildings: Building[] = [];
  const doors: Door[] = [];
  let attempts = 0;
  while (buildings.length < loc.buildings && attempts < loc.buildings * 60) {
    attempts++;
    const w = rng.int(loc.buildingMin, loc.buildingMax + 1);
    const h = rng.int(loc.buildingMin, loc.buildingMax + 1);
    const x = rng.int(2, mapW - w - 2);
    const y = rng.int(2, mapH - h - 2);
    const candidate: Building = { x, y, w, h, isBase: false, door: { x, y, dx: 0, dy: -1 } };
    if (buildings.some((b) => overlaps(b, candidate, 2))) continue;
    if (touchesBlocked(tiles, candidate)) continue;
    const door = stampBuilding(tiles, candidate, rng);
    candidate.door = door;
    buildings.push(candidate);
    doors.push(door);
  }

  // The base is whichever building sits closest to the map centre.
  const centre = { x: midX, y: midY };
  let best = 0;
  let bestD = Infinity;
  buildings.forEach((b, i) => {
    const d = Math.hypot(b.x + b.w / 2 - centre.x, b.y + b.h / 2 - centre.y);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  const baseBuilding = buildings[best];
  let basePos: Vec = tileCenter(midX, midY);
  if (baseBuilding) {
    baseBuilding.isBase = true;
    basePos = tileCenter(
      Math.floor(baseBuilding.x + baseBuilding.w / 2),
      Math.floor(baseBuilding.y + baseBuilding.h / 2),
    );
    // The base compound has no tile walls of its own: its defence is the
    // abstract perimeter (base.wallHp), which threats stop at and chew through.
    // Leaving the footprint open means a breach actually lets them walk in.
    for (let ty = baseBuilding.y; ty < baseBuilding.y + baseBuilding.h; ty++) {
      for (let tx = baseBuilding.x; tx < baseBuilding.x + baseBuilding.w; tx++) {
        setTile(tiles, tx, ty, Tile.Floor);
      }
    }
  }

  // Clear the ground inside the perimeter: no trees and no water in the yard.
  // Ponds are carved before the base building is known, so one can land here;
  // draining it keeps the yard walkable and, for the renderer, dead level.
  const baseTx = Math.floor(basePos.x / CONFIG.tile);
  const baseTy = Math.floor(basePos.y / CONFIG.tile);
  const yard = Math.ceil(CONFIG.base.radiusTiles) + 2;
  for (let ty = baseTy - yard; ty <= baseTy + yard; ty++) {
    for (let tx = baseTx - yard; tx <= baseTx + yard; tx++) {
      if (Math.hypot(tx - baseTx, ty - baseTy) > CONFIG.base.radiusTiles + 2) continue;
      const t = tileAt(tiles, tx, ty);
      if (t === Tile.Tree || t === Tile.Water) setTile(tiles, tx, ty, Tile.Grass);
    }
  }

  // Trees grow before buildings are stamped, so a door can end up facing
  // straight into a trunk. Clear a short path out of every doorway, then make
  // sure every building can actually be reached from the base.
  for (const door of doors) clearDoorway(tiles, door, 3);
  connectBuildings(tiles, doors, basePos);

  // Loot containers, on the floor of non-base buildings.
  const containers: Container[] = [];
  let nextId = 1;
  const kinds: ResourceId[] = ['food', 'food', 'scrap', 'scrap', 'meds'];
  for (const b of buildings) {
    if (b.isBase) continue;
    const count = rng.int(1, 4);
    for (let i = 0; i < count; i++) {
      const tx = rng.int(b.x + 1, b.x + b.w - 1);
      const ty = rng.int(b.y + 1, b.y + b.h - 1);
      if (tileAt(tiles, tx, ty) !== Tile.Floor) continue;
      const kind = rng.pick(kinds);
      const base = kind === 'meds' ? rng.range(1, 3) : rng.range(6, 18);
      containers.push({
        id: nextId++,
        pos: tileCenter(tx, ty),
        kind,
        amount: Math.round(base * loc.lootRichness),
        searched: false,
      });
    }
  }

  return { tiles, buildings, containers, basePos, nextId };
}

function carveRoad(
  tiles: Uint8Array,
  x: number,
  y: number,
  length: number,
  width: number,
  dir: 'h' | 'v',
): void {
  for (let i = 0; i < length; i++) {
    for (let w = 0; w < width; w++) {
      if (dir === 'h') setTile(tiles, x + i, y + w, Tile.Road);
      else setTile(tiles, x + w, y + i, Tile.Road);
    }
  }
}

function overlaps(a: Building, b: Building, pad: number): boolean {
  return (
    a.x - pad < b.x + b.w &&
    a.x + a.w + pad > b.x &&
    a.y - pad < b.y + b.h &&
    a.y + a.h + pad > b.y
  );
}

/** Reject footprints that would sit on top of a road or in the water. */
function touchesBlocked(tiles: Uint8Array, b: Building): boolean {
  for (let ty = b.y - 1; ty <= b.y + b.h; ty++) {
    for (let tx = b.x - 1; tx <= b.x + b.w; tx++) {
      const t = tileAt(tiles, tx, ty);
      if (t === Tile.Road || t === Tile.Water) return true;
    }
  }
  return false;
}

/**
 * A couple of ponds in the low ground. Deliberately ponds and not a river: the
 * connectivity guarantee never carves water, so a watercourse across the map
 * could seal buildings off for good. A convex blob away from the roads and the
 * base yard can always be walked around.
 */
function carvePonds(tiles: Uint8Array, rng: Rng, avoidX: number, avoidY: number): void {
  const { mapW, mapH } = CONFIG;
  const count = rng.int(1, 4);
  for (let i = 0; i < count; i++) {
    for (let attempt = 0; attempt < 40; attempt++) {
      const cx = rng.int(7, mapW - 7);
      const cy = rng.int(7, mapH - 7);
      if (Math.hypot(cx - avoidX, cy - avoidY) < CONFIG.base.radiusTiles + 10) continue;
      const radius = rng.range(2.2, 4.0);
      // Irregular outline: eight radii around the compass, interpolated.
      const lobes = Array.from({ length: 8 }, () => rng.range(0.72, 1.22));
      if (!areaClear(tiles, cx, cy, radius + 2)) continue;
      for (let ty = Math.floor(cy - radius - 1); ty <= Math.ceil(cy + radius + 1); ty++) {
        for (let tx = Math.floor(cx - radius - 1); tx <= Math.ceil(cx + radius + 1); tx++) {
          const dx = tx - cx;
          const dy = ty - cy;
          const d = Math.hypot(dx, dy);
          if (d > radius * 1.25) continue;
          const angle = ((Math.atan2(dy, dx) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2);
          const slot = angle * 8;
          const a = lobes[Math.floor(slot) % 8]!;
          const b = lobes[(Math.floor(slot) + 1) % 8]!;
          const f = slot - Math.floor(slot);
          if (d <= radius * (a + (b - a) * f)) setTile(tiles, tx, ty, Tile.Water);
        }
      }
      break;
    }
  }
}

/** True when every tile in the square is still plain grass. */
function areaClear(tiles: Uint8Array, cx: number, cy: number, radius: number): boolean {
  for (let ty = Math.floor(cy - radius); ty <= Math.ceil(cy + radius); ty++) {
    for (let tx = Math.floor(cx - radius); tx <= Math.ceil(cx + radius); tx++) {
      if (tileAt(tiles, tx, ty) !== Tile.Grass) return false;
    }
  }
  return true;
}

type Door = Doorway;

function stampBuilding(tiles: Uint8Array, b: Building, rng: Rng): Door {
  for (let ty = b.y; ty < b.y + b.h; ty++) {
    for (let tx = b.x; tx < b.x + b.w; tx++) {
      const edge = tx === b.x || ty === b.y || tx === b.x + b.w - 1 || ty === b.y + b.h - 1;
      setTile(tiles, tx, ty, edge ? Tile.Wall : Tile.Floor);
    }
  }
  // Punch a door on a random side.
  const side = rng.int(0, 4);
  let door: Door;
  if (side === 0) door = { x: b.x + rng.int(1, b.w - 1), y: b.y, dx: 0, dy: -1 };
  else if (side === 1) door = { x: b.x + rng.int(1, b.w - 1), y: b.y + b.h - 1, dx: 0, dy: 1 };
  else if (side === 2) door = { x: b.x, y: b.y + rng.int(1, b.h - 1), dx: -1, dy: 0 };
  else door = { x: b.x + b.w - 1, y: b.y + rng.int(1, b.h - 1), dx: 1, dy: 0 };

  setTile(tiles, door.x, door.y, Tile.Floor);
  return door;
}

/** Fell any trees standing in the first few tiles outside a doorway. */
function clearDoorway(tiles: Uint8Array, door: Door, length: number): void {
  for (let i = 1; i <= length; i++) {
    const tx = door.x + door.dx * i;
    const ty = door.y + door.dy * i;
    const t = tileAt(tiles, tx, ty);
    if (t === Tile.Wall) break; // ran into the neighbours; stop there
    if (t === Tile.Tree) setTile(tiles, tx, ty, Tile.Grass);
    // Widen by one on each side so the gap is never a single diagonal squeeze.
    for (const [ox, oy] of [
      [door.dy, door.dx],
      [-door.dy, -door.dx],
    ] as const) {
      if (tileAt(tiles, tx + ox, ty + oy) === Tile.Tree) {
        setTile(tiles, tx + ox, ty + oy, Tile.Grass);
      }
    }
  }
}

/**
 * Guarantees every doorway can be walked to from the base. Flood fills the open
 * tiles, then for each cut-off door runs a 0-1 BFS where stepping through a tree
 * costs 1 and open ground costs nothing, and fells the trees on the cheapest
 * route back to the connected area. Walls and water are never carved.
 */
function connectBuildings(tiles: Uint8Array, doors: Door[], basePos: Vec): void {
  const start = Math.floor(basePos.y / CONFIG.tile) * CONFIG.mapW + Math.floor(basePos.x / CONFIG.tile);
  let reachable = floodFill(tiles, start);

  for (const door of doors) {
    const index = door.y * CONFIG.mapW + door.x;
    if (reachable[index]) continue;
    if (carveToReachable(tiles, index, reachable)) {
      reachable = floodFill(tiles, start);
    }
  }
}

function floodFill(tiles: Uint8Array, start: number): Uint8Array {
  const seen = new Uint8Array(tiles.length);
  if (!isTileTraversable(tiles[start]!)) return seen;
  const queue = [start];
  seen[start] = 1;
  while (queue.length > 0) {
    const index = queue.pop()!;
    const tx = index % CONFIG.mapW;
    const ty = Math.floor(index / CONFIG.mapW);
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = tx + dx;
      const ny = ty + dy;
      if (nx < 0 || ny < 0 || nx >= CONFIG.mapW || ny >= CONFIG.mapH) continue;
      const next = ny * CONFIG.mapW + nx;
      if (seen[next] || !isTileTraversable(tiles[next]!)) continue;
      seen[next] = 1;
      queue.push(next);
    }
  }
  return seen;
}

const NEIGHBOURS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

function carveToReachable(tiles: Uint8Array, from: number, reachable: Uint8Array): boolean {
  const INF = 0x7fffffff;
  const dist = new Int32Array(tiles.length).fill(INF);
  const prev = new Int32Array(tiles.length).fill(-1);
  const deque: number[] = [from];
  dist[from] = 0;

  let target = -1;
  while (deque.length > 0) {
    const index = deque.shift()!;
    if (reachable[index]) {
      target = index;
      break;
    }
    const tx = index % CONFIG.mapW;
    const ty = Math.floor(index / CONFIG.mapW);
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = tx + dx;
      const ny = ty + dy;
      if (nx < 0 || ny < 0 || nx >= CONFIG.mapW || ny >= CONFIG.mapH) continue;
      const next = ny * CONFIG.mapW + nx;
      const tile = tiles[next]!;
      if (tile === Tile.Wall || tile === Tile.Water) continue;
      const cost = tile === Tile.Tree ? 1 : 0;
      if (dist[index]! + cost >= dist[next]!) continue;
      dist[next] = dist[index]! + cost;
      prev[next] = index;
      if (cost === 0) deque.unshift(next);
      else deque.push(next);
    }
  }

  if (target < 0) return false;
  for (let at = target; at !== -1; at = prev[at]!) {
    if (tiles[at] === Tile.Tree) tiles[at] = Tile.Grass;
  }
  return true;
}

/** A walkable tile centre near `pos`, searched outward in rings. */
export function findOpenNear(tiles: Uint8Array, pos: Vec, maxRings = 12, flying = false): Vec {
  const cx = Math.floor(pos.x / CONFIG.tile);
  const cy = Math.floor(pos.y / CONFIG.tile);
  for (let r = 0; r <= maxRings; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const t = tileAt(tiles, cx + dx, cy + dy);
        if (isTileTraversable(t, flying)) return tileCenter(cx + dx, cy + dy);
      }
    }
  }
  return pos;
}
