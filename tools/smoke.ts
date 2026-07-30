/**
 * Headless world check. `npm run smoke [seeds]`
 *
 * Generates a world and builds every render subsystem for a spread of seeds,
 * then asserts the things that are cheap to break and expensive to notice:
 *
 *   - nothing throws, and no height is NaN
 *   - relief and slope stay inside the budget in `src/render/terrain.ts`, so a
 *     hill can never hide a threat from the fixed camera
 *   - the base yard is dead level, so the perimeter fight stays readable
 *   - every loot container is still reachable on foot from the base — the
 *     generator's connectivity guarantee, re-proved now that ponds add solid
 *     tiles the carve pass is not allowed to cut through
 *   - triangle and draw-call counts have not run away
 *
 * It cannot catch shader compile errors or tell you whether the result looks
 * any good. Use `npm run shots` for that.
 */

import './dom-shim';

import * as THREE from 'three';
import { getLocation } from '../src/content/locations';
import { Rng } from '../src/core/rng';
import { CONFIG } from '../src/game/config';
import { Tile } from '../src/game/types';
import { generateWorld } from '../src/game/world';
import { buildVillage } from '../src/render/buildings';
import { buildCompound } from '../src/render/compound';
import { buildFlora } from '../src/render/flora';
import { paletteFor, sampleSky } from '../src/render/palette';
import { buildProps } from '../src/render/props';
import { MAX_STEP, RELIEF, Terrain } from '../src/render/terrain';

/** Bilinear sampling can graze fractionally past the clamp; allow for it. */
const SLACK = 1.02;
/** Above this, something has stopped being instanced. */
const MAX_DRAWS = 90;
const MAX_TRIS = 400_000;

const seedCount = Number(process.argv[2] ?? 40);

function countGeometry(root: THREE.Object3D): { tris: number; draws: number } {
  let tris = 0;
  let draws = 0;
  root.traverse((o) => {
    const obj = o as THREE.Mesh & { count?: number; isMesh?: boolean; isLineSegments?: boolean };
    if (!obj.isMesh && !obj.isLineSegments) return;
    draws++;
    const geometry = obj.geometry as THREE.BufferGeometry;
    const verts = geometry.index ? geometry.index.count : geometry.getAttribute('position').count;
    tris += (verts / 3) * (obj.count ?? 1);
  });
  return { tris, draws };
}

/** Flood fill from the base over walkable tiles. */
function reachableFrom(tiles: Uint8Array, tx: number, tz: number): Uint8Array {
  const seen = new Uint8Array(tiles.length);
  const start = tz * CONFIG.mapW + tx;
  const stack = [start];
  seen[start] = 1;
  while (stack.length > 0) {
    const index = stack.pop()!;
    const x = index % CONFIG.mapW;
    const z = Math.floor(index / CONFIG.mapW);
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const nx = x + dx;
      const nz = z + dz;
      if (nx < 0 || nz < 0 || nx >= CONFIG.mapW || nz >= CONFIG.mapH) continue;
      const next = nz * CONFIG.mapW + nx;
      const tile = tiles[next]!;
      if (seen[next] || tile === Tile.Wall || tile === Tile.Water || tile === Tile.Tree) continue;
      seen[next] = 1;
      stack.push(next);
    }
  }
  return seen;
}

let failures = 0;

for (let i = 0; i < seedCount; i++) {
  const seed = 1 + i * 977;
  const world = generateWorld(getLocation('village'), new Rng(seed));
  const palette = paletteFor('village');
  const baseX = world.basePos.x / CONFIG.tile;
  const baseZ = world.basePos.y / CONFIG.tile;

  const terrain = new Terrain({
    tiles: world.tiles,
    buildings: world.buildings,
    baseX,
    baseZ,
    seed,
    palette,
  });

  // Height field. Pads, pond beds and their skirts are deliberate cuts, so they
  // are measured separately from open ground.
  const nearTile = (x: number, z: number, kind: number, r: number): boolean => {
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const tx = Math.floor(x) + dx;
        const tz = Math.floor(z) + dz;
        if (tx < 0 || tz < 0 || tx >= CONFIG.mapW || tz >= CONFIG.mapH) continue;
        if (world.tiles[tz * CONFIG.mapW + tx] === kind) return true;
      }
    }
    return false;
  };

  let min = Infinity;
  let max = -Infinity;
  let cutStep = 0;
  let openStep = 0;
  let worst = '';
  for (let z = 0; z < CONFIG.mapH; z += 0.5) {
    for (let x = 0; x < CONFIG.mapW; x += 0.5) {
      const h = terrain.heightAt(x, z);
      if (!Number.isFinite(h)) throw new Error(`non-finite height at ${x},${z} (seed ${seed})`);
      const step = Math.abs(terrain.heightAt(x + 0.5, z) - h);
      cutStep = Math.max(cutStep, step);
      const cut =
        nearTile(x, z, Tile.Water, 3) ||
        nearTile(x, z, Tile.Wall, 3) ||
        nearTile(x, z, Tile.Floor, 3);
      if (cut) continue;
      min = Math.min(min, h);
      max = Math.max(max, h);
      if (step > openStep) {
        openStep = step;
        worst = `${x.toFixed(1)},${z.toFixed(1)}`;
      }
    }
  }

  let yardSpread = 0;
  const yardLevel = terrain.heightAt(baseX, baseZ);
  for (let a = 0; a < 16; a++) {
    const angle = (a / 16) * Math.PI * 2;
    for (let r = 1; r <= CONFIG.base.radiusTiles; r++) {
      const h = terrain.heightAt(baseX + Math.cos(angle) * r, baseZ + Math.sin(angle) * r);
      yardSpread = Math.max(yardSpread, Math.abs(h - yardLevel));
    }
  }

  const flora = buildFlora({ tiles: world.tiles, seed, palette, terrain, baseX, baseZ });
  const village = buildVillage({
    buildings: world.buildings,
    containers: world.containers,
    seed,
    palette,
    terrain,
  });
  const compound = buildCompound({ baseX, baseZ, tiles: world.tiles, seed, palette, terrain });
  const props = buildProps({ tiles: world.tiles, seed, palette, terrain, baseX, baseZ });

  // Exercise the per-frame paths, including every wall state.
  flora.update(1.5);
  terrain.tick(1.5);
  props.update(0.7);
  village.update(baseX, baseZ, 0.016);
  for (const [level, hp] of [
    [0, 120],
    [3, 60],
    [6, 0],
  ] as const) {
    compound.update(level, hp, 120, 0.6);
  }
  for (let t = 0; t <= 1.0001; t += 0.02) sampleSky(t, 0.4);

  const reach = reachableFrom(
    world.tiles,
    Math.floor(world.basePos.x / CONFIG.tile),
    Math.floor(world.basePos.y / CONFIG.tile),
  );
  const stranded = world.containers.filter((c) => {
    const tx = Math.floor(c.pos.x / CONFIG.tile);
    const tz = Math.floor(c.pos.y / CONFIG.tile);
    return !reach[tz * CONFIG.mapW + tx];
  }).length;

  const water = world.tiles.reduce((n, t) => n + (t === Tile.Water ? 1 : 0), 0);
  const stats = [terrain.mesh, flora.group, village.group, compound.group, props.group]
    .map(countGeometry)
    .reduce((a, b) => ({ tris: a.tris + b.tris, draws: a.draws + b.draws }));

  const problems: string[] = [];
  if (openStep > MAX_STEP * SLACK) problems.push(`slope ${openStep.toFixed(3)} @${worst}`);
  if (max - min > RELIEF * SLACK) problems.push(`relief ${(max - min).toFixed(2)}`);
  if (yardSpread > 0.02) problems.push(`yard ${yardSpread.toFixed(3)}`);
  if (stranded > 0) problems.push(`${stranded} stranded`);
  if (stats.draws > MAX_DRAWS) problems.push(`${stats.draws} draws`);
  if (stats.tris > MAX_TRIS) problems.push(`${(stats.tris / 1000).toFixed(0)}k tris`);
  if (problems.length > 0) failures++;

  console.log(
    `seed ${String(seed).padStart(6)} | relief ${(max - min).toFixed(2)} | slope ${openStep.toFixed(
      3,
    )} (cut ${cutStep.toFixed(2)}) | yard ±${yardSpread.toFixed(3)} | houses ${
      world.buildings.length - 1
    } | water ${String(water).padStart(3)} | ${(stats.tris / 1000).toFixed(0)}k tris ${
      stats.draws
    } draws` + (problems.length > 0 ? `   <== ${problems.join(', ')}` : ''),
  );
}

console.log(
  failures === 0
    ? `\n${seedCount} seeds ok`
    : `\n${failures} of ${seedCount} seeds failed`,
);
process.exit(failures === 0 ? 0 : 1);
