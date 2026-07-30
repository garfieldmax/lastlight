import type { Location } from '../content/locations';
import type { Vec } from '../core/math';
import { clamp } from '../core/math';
import type { Rng } from '../core/rng';
import { CONFIG } from './config';
import type { Building, Container, ResourceId } from './types';
import { Tile } from './types';

const SOLID = new Set<number>([Tile.Tree, Tile.Water, Tile.Wall]);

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

export function isSolidAtPixel(tiles: Uint8Array, x: number, y: number, flying = false): boolean {
  const tile = tileAt(tiles, Math.floor(x / CONFIG.tile), Math.floor(y / CONFIG.tile));
  // Flyers clear trees and water; a building wall still stops them.
  if (flying) return tile === Tile.Wall;
  return SOLID.has(tile);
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

  // Trees on open ground.
  for (let i = 0; i < tiles.length; i++) {
    if (tiles[i] === Tile.Grass && rng.chance(loc.treeDensity)) tiles[i] = Tile.Tree;
  }

  // Buildings.
  const buildings: Building[] = [];
  let attempts = 0;
  while (buildings.length < loc.buildings && attempts < loc.buildings * 60) {
    attempts++;
    const w = rng.int(loc.buildingMin, loc.buildingMax + 1);
    const h = rng.int(loc.buildingMin, loc.buildingMax + 1);
    const x = rng.int(2, mapW - w - 2);
    const y = rng.int(2, mapH - h - 2);
    const candidate: Building = { x, y, w, h, isBase: false };
    if (buildings.some((b) => overlaps(b, candidate, 2))) continue;
    if (touchesRoadOnly(tiles, candidate)) continue;
    buildings.push(candidate);
    stampBuilding(tiles, candidate, rng);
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

/** Reject footprints that would sit on top of a road. */
function touchesRoadOnly(tiles: Uint8Array, b: Building): boolean {
  for (let ty = b.y; ty < b.y + b.h; ty++) {
    for (let tx = b.x; tx < b.x + b.w; tx++) {
      if (tileAt(tiles, tx, ty) === Tile.Road) return true;
    }
  }
  return false;
}

function stampBuilding(tiles: Uint8Array, b: Building, rng: Rng): void {
  for (let ty = b.y; ty < b.y + b.h; ty++) {
    for (let tx = b.x; tx < b.x + b.w; tx++) {
      const edge = tx === b.x || ty === b.y || tx === b.x + b.w - 1 || ty === b.y + b.h - 1;
      setTile(tiles, tx, ty, edge ? Tile.Wall : Tile.Floor);
    }
  }
  // Punch a door on a random side.
  const side = rng.int(0, 4);
  if (side === 0) setTile(tiles, b.x + rng.int(1, b.w - 1), b.y, Tile.Floor);
  else if (side === 1) setTile(tiles, b.x + rng.int(1, b.w - 1), b.y + b.h - 1, Tile.Floor);
  else if (side === 2) setTile(tiles, b.x, b.y + rng.int(1, b.h - 1), Tile.Floor);
  else setTile(tiles, b.x + b.w - 1, b.y + rng.int(1, b.h - 1), Tile.Floor);
}

/** A walkable tile centre near `pos`, searched outward in rings. */
export function findOpenNear(tiles: Uint8Array, pos: Vec, maxRings = 12): Vec {
  const cx = Math.floor(pos.x / CONFIG.tile);
  const cy = Math.floor(pos.y / CONFIG.tile);
  for (let r = 0; r <= maxRings; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const t = tileAt(tiles, cx + dx, cy + dy);
        if (!SOLID.has(t)) return tileCenter(cx + dx, cy + dy);
      }
    }
  }
  return pos;
}
