import * as THREE from 'three';
import { Noise2D } from '../core/noise';
import { CONFIG } from '../game/config';
import type { Building } from '../game/types';
import { Tile } from '../game/types';
import type { LocationPalette } from './palette';

/**
 * The landscape.
 *
 * **The simulation is flat and stays flat.** Nothing here feeds back into
 * collision, steering or pathfinding — `heightAt` is a render-time lookup that
 * decides where a character's feet are drawn, nothing more. That is what makes
 * terrain cheap: a hill is texture, never an obstacle.
 *
 * Because a hill can never block anything, it must never *hide* anything
 * either. Total relief is normalised to `RELIEF` and adjacent cells are clamped
 * to `MAX_STEP`, so with the fixed camera a threat is always visible before it
 * reaches you. Those two numbers are gameplay numbers wearing art clothes.
 */

/** Grid cells per tile. 2 gives a 0.5-unit cell: ~40k triangles over the map. */
const RES = 2;
/**
 * Peak-to-trough height of the whole map, in tiles, and the largest height
 * change between neighbouring cells (~31° at RES 2).
 *
 * Exported because `tools/smoke.ts` asserts against them: they are the budget
 * that stops a hill from hiding a threat, so a change here is a gameplay change
 * and the test should notice.
 */
export const RELIEF = 5.0;
export const MAX_STEP = 0.3;
/** How far below the local ground a water tile is dug. */
const WATER_DEPTH = 0.55;
/** How far the water surface sits below the surrounding bank. */
const WATER_DROP = 0.12;

export interface TerrainParams {
  tiles: Uint8Array;
  buildings: Building[];
  /** Base centre, in tiles. */
  baseX: number;
  baseZ: number;
  seed: number;
  palette: LocationPalette;
}

export class Terrain {
  readonly mesh: THREE.Mesh;
  /** Null when the map has no water tiles at all. */
  readonly water: THREE.Mesh | null;

  private readonly gw = CONFIG.mapW * RES;
  private readonly gh = CONFIG.mapH * RES;
  private readonly stride = this.gw + 1;
  private heights: Float32Array;
  private waterTime = { value: 0 };

  constructor(private params: TerrainParams) {
    const { fields, heights, preCarve } = this.buildHeights();
    this.heights = heights;
    this.mesh = this.buildMesh(fields);
    this.water = this.buildWater(fields.water, preCarve);
  }

  // ------------------------------------------------------------------ sampling

  /** Ground height at a point in scene units. Bilinear, clamped at the edges. */
  heightAt(x: number, z: number): number {
    const gx = clampf(x * RES, 0, this.gw);
    const gz = clampf(z * RES, 0, this.gh);
    const i = Math.min(Math.floor(gx), this.gw - 1);
    const j = Math.min(Math.floor(gz), this.gh - 1);
    const fx = gx - i;
    const fz = gz - j;
    const h = this.heights;
    const a = h[j * this.stride + i]!;
    const b = h[j * this.stride + i + 1]!;
    const c = h[(j + 1) * this.stride + i]!;
    const d = h[(j + 1) * this.stride + i + 1]!;
    return (a + (b - a) * fx) * (1 - fz) + (c + (d - c) * fx) * fz;
  }

  /** 0 on the flat, rising toward 1 on the steepest ground the clamp allows. */
  slopeAt(x: number, z: number): number {
    const e = 0.5;
    const dx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
    const dz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    return Math.min(1, Math.hypot(dx, dz) / (2 * e) / 0.7);
  }

  /** Advances the water ripple. Cheap enough to call every frame. */
  tick(elapsed: number): void {
    this.waterTime.value = elapsed;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    disposeMaterial(this.mesh.material);
    if (this.water) {
      this.water.geometry.dispose();
      disposeMaterial(this.water.material);
    }
  }

  // ------------------------------------------------------------------- heights

  private buildHeights(): {
    heights: Float32Array;
    preCarve: Float32Array;
    fields: TileFields;
  } {
    const { mapW, mapH } = CONFIG;
    const { tiles, seed, buildings, baseX, baseZ } = this.params;
    const n = this.stride * (this.gh + 1);
    const noise = new Noise2D(seed);

    // 1. Raw relief: rolling hills, a broad tilt, and one rocky spine so the
    //    horizon is not a uniform field of lumps.
    const heights = new Float32Array(n);
    let min = Infinity;
    let max = -Infinity;
    for (let j = 0; j <= this.gh; j++) {
      for (let i = 0; i <= this.gw; i++) {
        const x = i / RES;
        const z = j / RES;
        // A high gain on the first term keeps the small octaves alive: without
        // them the map is three big lumps and reads as flat from the camera.
        const h =
          (noise.fbm(x * 0.05, z * 0.05, 5, 2, 0.62) - 0.5) * 3.8 +
          (noise.fbm(x * 0.013 + 50, z * 0.013 + 50, 2) - 0.5) * 2.4 +
          (noise.ridge(x * 0.021 + 200, z * 0.021 + 200, 3) - 0.55) * 1.5;
        heights[j * this.stride + i] = h;
        if (h < min) min = h;
        if (h > max) max = h;
      }
    }
    // Normalise so every seed gets the same relief budget.
    const scale = max - min > 1e-4 ? RELIEF / (max - min) : 0;
    const mid = (min + max) / 2;
    for (let k = 0; k < n; k++) heights[k] = (heights[k]! - mid) * scale;

    // 2. Tile fields, sampled smoothly so material edges are not stair-stepped.
    const fields = buildTileFields(tiles, mapW, mapH);

    // 3. Grade toward a heavily smoothed version wherever people built: roads
    //    become cuts with a verge, house pads sit on level ground.
    const smooth = boxBlurGrid(heights, this.stride, this.gh + 1, 4);
    for (let j = 0; j <= this.gh; j++) {
      for (let i = 0; i <= this.gw; i++) {
        const k = j * this.stride + i;
        const flat = clampf(sampleField(fields.built, mapW, mapH, i / RES, j / RES) * 1.5, 0, 1);
        heights[k] = heights[k]! + (smooth[k]! - heights[k]!) * flat;
      }
    }

    // 4. Nothing steeper than a character can be drawn standing on.
    this.relaxSlopes(heights);

    const preCarve = heights.slice();

    // 5. Level pads under every building footprint, with a skirt so the cut
    //    blends instead of forming a cliff.
    const locked = new Uint8Array(n);
    for (const b of buildings) this.stampPad(heights, b, locked);

    // 6. The base yard is dead level: the perimeter fight has to stay readable.
    this.stampCircle(heights, baseX, baseZ, CONFIG.base.radiusTiles + 1.2, 3.0, locked);

    // 7. Those stamps can leave their skirts steeper than the clamp allows, so
    //    relax once more — with the levelled ground itself pinned.
    this.relaxSlopes(heights, locked);

    // 8. Dig the water out.
    for (let j = 0; j <= this.gh; j++) {
      for (let i = 0; i <= this.gw; i++) {
        const w = sampleField(fields.water, mapW, mapH, i / RES, j / RES);
        if (w > 0.001) heights[j * this.stride + i]! -= WATER_DEPTH * smoothstep(w);
      }
    }

    return { heights, preCarve, fields };
  }

  /**
   * Irons out anything steeper than `MAX_STEP`. `locked` vertices — the level
   * ground under a house or inside the base yard — are never moved; their
   * neighbours absorb the whole correction instead, so the pads stay flat and
   * only their skirts get graded.
   */
  private relaxSlopes(h: Float32Array, locked?: Uint8Array): void {
    for (let pass = 0; pass < 12; pass++) {
      for (let j = 0; j <= this.gh; j++) {
        for (let i = 0; i <= this.gw; i++) {
          const k = j * this.stride + i;
          if (i < this.gw) this.limit(h, k, k + 1, locked);
          if (j < this.gh) this.limit(h, k, k + this.stride, locked);
        }
      }
    }
  }

  private limit(h: Float32Array, a: number, b: number, locked?: Uint8Array): void {
    const d = h[b]! - h[a]!;
    const over = Math.abs(d) - MAX_STEP;
    if (over <= 0) return;
    const lockedA = locked ? locked[a] === 1 : false;
    const lockedB = locked ? locked[b] === 1 : false;
    if (lockedA && lockedB) return;
    const s = Math.sign(d);
    if (lockedA) h[b]! -= s * over;
    else if (lockedB) h[a]! += s * over;
    else {
      h[a]! += (s * over) / 2;
      h[b]! -= (s * over) / 2;
    }
  }

  /** Flattens a rectangle to its own average height, feathered at the edge. */
  private stampPad(h: Float32Array, b: Building, locked: Uint8Array): void {
    const skirt = 2.1;
    const x0 = b.x - skirt;
    const x1 = b.x + b.w + skirt;
    const z0 = b.y - skirt;
    const z1 = b.y + b.h + skirt;

    let sum = 0;
    let count = 0;
    for (let j = Math.ceil(b.y * RES); j <= Math.floor((b.y + b.h) * RES); j++) {
      for (let i = Math.ceil(b.x * RES); i <= Math.floor((b.x + b.w) * RES); i++) {
        if (!this.inGrid(i, j)) continue;
        sum += h[j * this.stride + i]!;
        count++;
      }
    }
    if (count === 0) return;
    const level = sum / count;

    for (let j = Math.floor(z0 * RES); j <= Math.ceil(z1 * RES); j++) {
      for (let i = Math.floor(x0 * RES); i <= Math.ceil(x1 * RES); i++) {
        if (!this.inGrid(i, j)) continue;
        const x = i / RES;
        const z = j / RES;
        // Distance outside the footprint, 0 while inside.
        const dx = Math.max(b.x - x, 0, x - (b.x + b.w));
        const dz = Math.max(b.y - z, 0, z - (b.y + b.h));
        const d = Math.hypot(dx, dz);
        if (d > skirt) continue;
        const k = smoothstep(1 - d / skirt);
        const idx = j * this.stride + i;
        h[idx] = h[idx]! + (level - h[idx]!) * k;
        if (d <= 0.001) locked[idx] = 1;
      }
    }
  }

  private stampCircle(
    h: Float32Array,
    cx: number,
    cz: number,
    radius: number,
    skirt: number,
    locked: Uint8Array,
  ): void {
    let sum = 0;
    let count = 0;
    const outer = radius + skirt;
    for (let j = Math.floor((cz - outer) * RES); j <= Math.ceil((cz + outer) * RES); j++) {
      for (let i = Math.floor((cx - outer) * RES); i <= Math.ceil((cx + outer) * RES); i++) {
        if (!this.inGrid(i, j)) continue;
        if (Math.hypot(i / RES - cx, j / RES - cz) > radius) continue;
        sum += h[j * this.stride + i]!;
        count++;
      }
    }
    if (count === 0) return;
    const level = sum / count;

    for (let j = Math.floor((cz - outer) * RES); j <= Math.ceil((cz + outer) * RES); j++) {
      for (let i = Math.floor((cx - outer) * RES); i <= Math.ceil((cx + outer) * RES); i++) {
        if (!this.inGrid(i, j)) continue;
        const d = Math.hypot(i / RES - cx, j / RES - cz);
        if (d > outer) continue;
        const k = d <= radius ? 1 : smoothstep(1 - (d - radius) / skirt);
        const idx = j * this.stride + i;
        h[idx] = h[idx]! + (level - h[idx]!) * k;
        if (d <= radius) locked[idx] = 1;
      }
    }
  }

  private inGrid(i: number, j: number): boolean {
    return i >= 0 && j >= 0 && i <= this.gw && j <= this.gh;
  }

  // -------------------------------------------------------------------- meshes

  private buildMesh(fields: TileFields): THREE.Mesh {
    const { mapW, mapH } = CONFIG;
    const pal = this.params.palette.ground;
    const noise = new Noise2D(this.params.seed ^ 0x9e37);
    const vertCount = this.stride * (this.gh + 1);

    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);

    const grassA = new THREE.Color(pal.grassA);
    const grassB = new THREE.Color(pal.grassB);
    const dryGrass = new THREE.Color(pal.dryGrass);
    const dirt = new THREE.Color(pal.dirt);
    const rock = new THREE.Color(pal.rock);
    const sand = new THREE.Color(pal.sand);
    const road = new THREE.Color(pal.road);
    const roadLine = new THREE.Color(pal.roadLine);
    const floor = new THREE.Color(pal.floor);
    const bed = new THREE.Color(pal.waterBed);
    const c = new THREE.Color();
    const scratch = new THREE.Color();

    for (let j = 0; j <= this.gh; j++) {
      for (let i = 0; i <= this.gw; i++) {
        const k = j * this.stride + i;
        const x = i / RES;
        const z = j / RES;
        const y = this.heights[k]!;

        positions[k * 3] = x;
        positions[k * 3 + 1] = y;
        positions[k * 3 + 2] = z;
        uvs[k * 2] = x;
        uvs[k * 2 + 1] = z;

        // Grass, varied by two octaves so patches never repeat. The raw fbm
        // clusters around the middle, so it is stretched to use the full range
        // — otherwise every patch is the same green and the map reads as a
        // painted sheet.
        const blend = clampf((noise.fbm(x * 0.1, z * 0.1, 3) - 0.34) / 0.32, 0, 1);
        c.copy(grassA).lerp(grassB, smoothstep(blend));
        // Dry patches where the ground has gone over.
        const dry = clampf((noise.fbm(x * 0.037 + 300, z * 0.037 + 300, 2) - 0.52) / 0.24, 0, 1);
        if (dry > 0) c.lerp(dryGrass, dry * 0.75);

        // Slope exposes rock; the steepest ground is bare.
        const slope = this.slopeAt(x, z);
        if (slope > 0.14) c.lerp(rock, clampf((slope - 0.14) / 0.42, 0, 0.92));

        // Worn dirt around anything people use.
        const built = sampleField(fields.built, mapW, mapH, x, z);
        const roadK = sampleField(fields.road, mapW, mapH, x, z);
        const floorK = sampleField(fields.floor, mapW, mapH, x, z);
        const waterK = sampleField(fields.water, mapW, mapH, x, z);
        const wear = clampf(built * 1.7, 0, 1) * (1 - roadK) * (1 - floorK);
        if (wear > 0) c.lerp(dirt, wear * (0.35 + noise.at(x * 0.7, z * 0.7) * 0.45));

        // Bank, then bed.
        if (waterK > 0) {
          c.lerp(sand, clampf(waterK * 2.2, 0, 1) * 0.8);
          if (waterK > 0.55) c.lerp(bed, (waterK - 0.55) / 0.45);
        }

        // Metalled surfaces last; they cover whatever is under them.
        if (roadK > 0.02) {
          const grit = 0.86 + noise.at(x * 2.3, z * 2.3) * 0.28;
          c.lerp(scratch.copy(road).multiplyScalar(grit), clampf(roadK * 1.25, 0, 1));
          if (isRoadCentre(this.params.tiles, x, z)) {
            c.lerp(roadLine, 0.45 * clampf(roadK, 0, 1));
          }
        }
        if (floorK > 0.02) c.lerp(floor, clampf(floorK * 1.3, 0, 1));

        colors[k * 3] = c.r;
        colors[k * 3 + 1] = c.g;
        colors[k * 3 + 2] = c.b;
      }
    }

    const indices = new Uint32Array(this.gw * this.gh * 6);
    let w = 0;
    for (let j = 0; j < this.gh; j++) {
      for (let i = 0; i < this.gw; i++) {
        const a = j * this.stride + i;
        const b = a + 1;
        const cc = a + this.stride;
        const d = cc + 1;
        indices[w++] = a;
        indices[w++] = cc;
        indices[w++] = b;
        indices[w++] = b;
        indices[w++] = cc;
        indices[w++] = d;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();

    const detail = makeDetailTexture(this.params.seed);
    detail.repeat.set(CONFIG.mapW / 3, CONFIG.mapH / 3);

    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        map: detail,
        roughness: 0.96,
        metalness: 0,
      }),
    );
    mesh.receiveShadow = true;
    return mesh;
  }

  private buildWater(waterField: Float32Array, preCarve: Float32Array): THREE.Mesh | null {
    const { mapW, mapH } = CONFIG;
    const positions: number[] = [];
    const indices: number[] = [];
    const index = new Map<number, number>();

    const vertexFor = (i: number, j: number): number => {
      const key = j * this.stride + i;
      const found = index.get(key);
      if (found !== undefined) return found;
      const id = positions.length / 3;
      positions.push(i / RES, preCarve[key]! - WATER_DROP, j / RES);
      index.set(key, id);
      return id;
    };

    for (let j = 0; j < this.gh; j++) {
      for (let i = 0; i < this.gw; i++) {
        const cx = (i + 0.5) / RES;
        const cz = (j + 0.5) / RES;
        if (sampleField(waterField, mapW, mapH, cx, cz) < 0.4) continue;
        const a = vertexFor(i, j);
        const b = vertexFor(i + 1, j);
        const c = vertexFor(i, j + 1);
        const d = vertexFor(i + 1, j + 1);
        indices.push(a, c, b, b, c, d);
      }
    }
    if (indices.length === 0) return null;

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    const material = new THREE.MeshStandardMaterial({
      color: '#3f7f9c',
      transparent: true,
      opacity: 0.82,
      roughness: 0.14,
      metalness: 0.1,
      envMapIntensity: 1,
    });
    // Ripples: displace the surface and bend its normals, so it catches the sky
    // instead of sitting there as a flat blue lid. Lighting and fog come free
    // from the standard material.
    const time = this.waterTime;
    material.customProgramCacheKey = () => 'water-ripple';
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = time;
      shader.vertexShader =
        'uniform float uTime;\n' +
        shader.vertexShader
          .replace(
            '#include <beginnormal_vertex>',
            `#include <beginnormal_vertex>
             objectNormal = normalize(objectNormal + vec3(
               cos(position.x * 2.3 + uTime * 1.5) * 0.30,
               0.0,
               cos(position.z * 3.1 - uTime * 1.1) * 0.26));`,
          )
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
             transformed.y += sin(position.x * 2.3 + uTime * 1.5) * 0.028
                            + sin(position.z * 3.1 - uTime * 1.1) * 0.022;`,
          );
    };

    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    return mesh;
  }
}

// -------------------------------------------------------------------- helpers

interface TileFields {
  /** Road tiles, smoothed. */
  road: Float32Array;
  /** Building interiors and walls, smoothed. */
  floor: Float32Array;
  water: Float32Array;
  /** Anything people made: the grade-flat mask. */
  built: Float32Array;
}

function buildTileFields(tiles: Uint8Array, mapW: number, mapH: number): TileFields {
  const n = mapW * mapH;
  const road = new Float32Array(n);
  const floor = new Float32Array(n);
  const water = new Float32Array(n);
  const built = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = tiles[i]!;
    if (t === Tile.Road) road[i] = 1;
    if (t === Tile.Floor || t === Tile.Wall) floor[i] = 1;
    if (t === Tile.Water) water[i] = 1;
    if (t === Tile.Road || t === Tile.Floor || t === Tile.Wall) built[i] = 1;
  }
  return {
    road: boxBlurGrid(road, mapW, mapH, 1),
    floor: boxBlurGrid(floor, mapW, mapH, 1),
    water: boxBlurGrid(water, mapW, mapH, 1),
    built: boxBlurGrid(built, mapW, mapH, 3),
  };
}

/** Bilinear read of a per-tile field at a point in scene units. */
function sampleField(field: Float32Array, mapW: number, mapH: number, x: number, z: number): number {
  const u = clampf(x - 0.5, 0, mapW - 1);
  const v = clampf(z - 0.5, 0, mapH - 1);
  const i = Math.min(Math.floor(u), mapW - 2);
  const j = Math.min(Math.floor(v), mapH - 2);
  const fx = u - i;
  const fz = v - j;
  const a = field[j * mapW + i]!;
  const b = field[j * mapW + i + 1]!;
  const c = field[(j + 1) * mapW + i]!;
  const d = field[(j + 1) * mapW + i + 1]!;
  return (a + (b - a) * fx) * (1 - fz) + (c + (d - c) * fx) * fz;
}

function boxBlurGrid(src: Float32Array, w: number, h: number, passes: number): Float32Array {
  let a = src.slice();
  let b = new Float32Array(src.length);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            sum += a[ny * w + nx]!;
            count++;
          }
        }
        b[y * w + x] = sum / count;
      }
    }
    const t = a;
    a = b;
    b = t;
  }
  return a;
}

/** True on the middle lane of a road wide enough to have one, on a dash. */
function isRoadCentre(tiles: Uint8Array, x: number, z: number): boolean {
  const tx = Math.floor(x);
  const tz = Math.floor(z);
  const at = (ax: number, az: number): number => {
    if (ax < 0 || az < 0 || ax >= CONFIG.mapW || az >= CONFIG.mapH) return -1;
    return tiles[az * CONFIG.mapW + ax]!;
  };
  if (at(tx, tz) !== Tile.Road) return false;
  const horizontal = at(tx, tz - 1) === Tile.Road && at(tx, tz + 1) === Tile.Road;
  const vertical = at(tx - 1, tz) === Tile.Road && at(tx + 1, tz) === Tile.Road;
  if (horizontal && !vertical) return tx % 4 < 2;
  if (vertical && !horizontal) return tz % 4 < 2;
  return false;
}

/**
 * A tiling grain multiplied over the vertex colours. Without it the ground is
 * visibly a smooth gradient once the camera zooms in.
 */
function makeDetailTexture(seed: number): THREE.Texture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(size, size);
  const noise = new Noise2D(seed ^ 0x51ed);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Wrapped sample so the tile has no seam.
      const u = (x / size) * 8;
      const v = (y / size) * 8;
      const n =
        noise.fbm(u, v, 3) * 0.6 +
        noise.at(u * 4, v * 4) * 0.25 +
        noise.at(u * 11, v * 11) * 0.15;
      const value = Math.round(184 + n * 76);
      const k = (y * size + x) * 4;
      image.data[k] = value;
      image.data[k + 1] = value;
      image.data[k + 2] = value;
      image.data[k + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function disposeMaterial(m: THREE.Material | THREE.Material[]): void {
  if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
  else m.dispose();
}

function clampf(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(t: number): number {
  const k = clampf(t, 0, 1);
  return k * k * (3 - 2 * k);
}
