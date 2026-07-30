import * as THREE from 'three';
import { hash01, Noise2D } from '../core/noise';
import { CONFIG } from '../game/config';
import { Tile } from '../game/types';
import { applyWind, lumpySphere, mergeParts, type Part } from './geo';
import type { LocationPalette } from './palette';
import { shade } from './palette';
import type { Terrain } from './terrain';

/**
 * Everything that grows on the ground.
 *
 * One `InstancedMesh` per archetype, so the whole map's planting costs about a
 * dozen draw calls. Placement is hashed from the run seed and the tile index —
 * no RNG stream — so scattering is order-independent and a reload is identical.
 *
 * Grass and canopies sway. That motion is doing more work than any amount of
 * extra polygon: a still landscape reads as a diorama.
 */

export interface FloraParams {
  tiles: Uint8Array;
  seed: number;
  palette: LocationPalette;
  terrain: Terrain;
  /** Base centre in tiles; planting thins out inside the yard. */
  baseX: number;
  baseZ: number;
}

export interface Flora {
  group: THREE.Group;
  update(elapsed: number): void;
  dispose(): void;
}

export function buildFlora(params: FloraParams): Flora {
  const group = new THREE.Group();
  const time = { value: 0 };
  const disposables: (THREE.BufferGeometry | THREE.Material | THREE.Texture)[] = [];

  const trees = buildTrees(params, time);
  const tufts = buildTufts(params, time);
  const rocks = buildRocks(params);

  for (const layer of [...trees, ...tufts, ...rocks]) {
    group.add(layer.mesh);
    disposables.push(layer.mesh.geometry, layer.mesh.material as THREE.Material);
    if (layer.texture) disposables.push(layer.texture);
  }

  return {
    group,
    update(elapsed) {
      time.value = elapsed;
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

interface Layer {
  mesh: THREE.InstancedMesh;
  texture?: THREE.Texture;
}

// ------------------------------------------------------------------- placement

/** Tiles that will never carry planting. */
function plantable(tiles: Uint8Array, tx: number, tz: number): boolean {
  if (tx < 0 || tz < 0 || tx >= CONFIG.mapW || tz >= CONFIG.mapH) return false;
  const t = tiles[tz * CONFIG.mapW + tx]!;
  return t === Tile.Grass || t === Tile.Tree;
}

// ----------------------------------------------------------------------- trees

function buildTrees(params: FloraParams, time: { value: number }): Layer[] {
  const { tiles, seed, palette, terrain } = params;

  const archetypes = [
    () => pine(palette),
    () => broadleaf(palette, seed),
    () => birch(palette, seed),
    () => snag(palette),
    () => fallenLog(palette),
  ];
  // Weights: mostly living trees, a scattering of dead ones for the tone.
  const weights = [0.26, 0.34, 0.16, 0.16, 0.08];

  const buckets: number[][] = archetypes.map(() => []);
  for (let i = 0; i < tiles.length; i++) {
    if (tiles[i] !== Tile.Tree) continue;
    const r = hash01(i, 7, seed ^ 0x7ee5);
    let acc = 0;
    let pick = 0;
    for (let k = 0; k < weights.length; k++) {
      acc += weights[k]!;
      if (r < acc) {
        pick = k;
        break;
      }
    }
    buckets[pick]!.push(i);
  }

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.9,
    metalness: 0,
  });
  applyWind(material, time, 0.055, 0.9, 1.5);

  const layers: Layer[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const tint = new THREE.Color();

  buckets.forEach((cells, index) => {
    if (cells.length === 0) return;
    const geometry = archetypes[index]!();
    const mesh = new THREE.InstancedMesh(geometry, material, cells.length);
    mesh.castShadow = true;
    mesh.receiveShadow = false;

    cells.forEach((cell, i) => {
      const tx = cell % CONFIG.mapW;
      const tz = Math.floor(cell / CONFIG.mapW);
      const jx = hash01(cell, 1, seed);
      const jz = hash01(cell, 2, seed);
      const x = tx + 0.2 + jx * 0.6;
      const z = tz + 0.2 + jz * 0.6;
      const s = 0.78 + hash01(cell, 3, seed) * 0.55;

      pos.set(x, terrain.heightAt(x, z) - 0.05, z);
      q.setFromAxisAngle(UP, hash01(cell, 4, seed) * Math.PI * 2);
      scl.set(s, s * (0.85 + hash01(cell, 5, seed) * 0.35), s);
      m.compose(pos, q, scl);
      mesh.setMatrixAt(i, m);

      const v = 0.86 + hash01(cell, 6, seed) * 0.3;
      tint.setRGB(v, v * (0.96 + hash01(cell, 8, seed) * 0.1), v * 0.95);
      mesh.setColorAt(i, tint);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    layers.push({ mesh });
  });

  return layers;
}

const UP = new THREE.Vector3(0, 1, 0);

function pine(pal: LocationPalette): THREE.BufferGeometry {
  const parts: Part[] = [];
  const trunk = new THREE.CylinderGeometry(0.08, 0.14, 1.5, 6);
  trunk.translate(0, 0.75, 0);
  parts.push({ geo: trunk, color: pal.flora.trunk });

  for (let i = 0; i < 3; i++) {
    const r = 0.62 - i * 0.16;
    const cone = new THREE.ConeGeometry(r, 1.0 - i * 0.12, 8);
    cone.translate(0, 1.15 + i * 0.55, 0);
    parts.push({ geo: cone, color: i === 2 ? shade(pal.flora.canopy[0]!, 0.08) : pal.flora.canopy[0]! });
  }
  return mergeParts(parts);
}

function broadleaf(pal: LocationPalette, seed: number): THREE.BufferGeometry {
  const parts: Part[] = [];
  const trunk = new THREE.CylinderGeometry(0.1, 0.19, 1.5, 7);
  trunk.translate(0, 0.75, 0);
  parts.push({ geo: trunk, color: pal.flora.trunk });

  // Two branches lifting into the canopy, so the silhouette is not a lollipop.
  for (const dir of [-1, 1]) {
    const branch = new THREE.CylinderGeometry(0.05, 0.08, 0.8, 5);
    branch.rotateZ(dir * 0.6);
    branch.translate(dir * 0.22, 1.5, dir * 0.08);
    parts.push({ geo: branch, color: pal.flora.trunk });
  }

  const blobs: [number, number, number, number][] = [
    [0, 2.0, 0, 0.72],
    [-0.42, 1.72, 0.16, 0.5],
    [0.38, 1.8, -0.2, 0.54],
    [0.05, 2.35, 0.22, 0.42],
  ];
  blobs.forEach(([x, y, z, r], i) => {
    const blob = lumpySphere(r, seed + i * 31, 0.18);
    blob.translate(x, y, z);
    parts.push({ geo: blob, color: pal.flora.canopy[(i + 1) % pal.flora.canopy.length]! });
  });
  return mergeParts(parts);
}

function birch(pal: LocationPalette, seed: number): THREE.BufferGeometry {
  const parts: Part[] = [];
  const stems: [number, number, number][] = [
    [0, 0, 1],
    [-0.28, 0.16, 0.82],
    [0.24, -0.2, 0.7],
  ];
  stems.forEach(([x, z, s], i) => {
    const trunk = new THREE.CylinderGeometry(0.055 * s, 0.085 * s, 1.9 * s, 6);
    trunk.rotateZ((i - 1) * 0.07);
    trunk.translate(x, 0.95 * s, z);
    parts.push({ geo: trunk, color: pal.flora.trunkPale });

    const blob = lumpySphere(0.44 * s, seed + i * 17, 0.2);
    blob.scale(1, 0.85, 1);
    blob.translate(x, 2.0 * s, z);
    parts.push({ geo: blob, color: pal.flora.canopy[(i + 2) % pal.flora.canopy.length]! });
  });
  return mergeParts(parts);
}

function snag(pal: LocationPalette): THREE.BufferGeometry {
  const parts: Part[] = [];
  const trunk = new THREE.CylinderGeometry(0.07, 0.17, 1.7, 6);
  trunk.rotateZ(0.06);
  trunk.translate(0, 0.85, 0);
  parts.push({ geo: trunk, color: shade(pal.flora.trunk, 0.12) });

  const stubs: [number, number, number, number][] = [
    [0.7, 1.15, 0.2, 0.5],
    [-0.9, 1.45, -0.3, 0.42],
    [0.4, 0.9, -0.7, 0.34],
  ];
  for (const [angle, y, tilt, len] of stubs) {
    const stub = new THREE.CylinderGeometry(0.03, 0.055, len, 5);
    stub.rotateZ(Math.PI / 2 - 0.5);
    stub.translate(len * 0.35, y, 0);
    stub.rotateY(angle * Math.PI);
    stub.translate(0, tilt * 0.12, 0);
    parts.push({ geo: stub, color: shade(pal.flora.trunk, 0.18) });
  }
  return mergeParts(parts);
}

function fallenLog(pal: LocationPalette): THREE.BufferGeometry {
  const parts: Part[] = [];
  const log = new THREE.CylinderGeometry(0.17, 0.2, 2.2, 7);
  log.rotateZ(Math.PI / 2);
  log.rotateY(0.4);
  log.translate(0.2, 0.19, 0);
  parts.push({ geo: log, color: shade(pal.flora.trunk, -0.1) });

  const stump = new THREE.CylinderGeometry(0.22, 0.26, 0.42, 8);
  stump.translate(-1.1, 0.21, 0.3);
  parts.push({ geo: stump, color: pal.flora.trunk });

  const moss = lumpySphere(0.3, 991, 0.25);
  moss.scale(1.2, 0.4, 1);
  moss.translate(0.4, 0.32, 0.05);
  parts.push({ geo: moss, color: pal.flora.canopy[2]! });
  return mergeParts(parts);
}

// ------------------------------------------------------------- grass & flowers

function buildTufts(params: FloraParams, time: { value: number }): Layer[] {
  const { tiles, seed, palette, terrain, baseX, baseZ } = params;
  const noise = new Noise2D(seed ^ 0x6a5a);

  const grassSpots: number[] = [];
  const flowerSpots: number[] = [];
  for (let tz = 0; tz < CONFIG.mapH; tz++) {
    for (let tx = 0; tx < CONFIG.mapW; tx++) {
      if (!plantable(tiles, tx, tz)) continue;
      const cell = tz * CONFIG.mapW + tx;
      // Density varies over the map so the meadow has thin and thick patches.
      const density = 0.2 + noise.fbm(tx * 0.08, tz * 0.08, 3) * 1.2;
      const inYard = Math.hypot(tx - baseX, tz - baseZ) < CONFIG.base.radiusTiles;
      const count = Math.round(density * (inYard ? 0.6 : 1.8));
      for (let k = 0; k < count; k++) {
        if (hash01(cell, 40 + k, seed) > 0.8) continue;
        grassSpots.push(cell * 8 + k);
      }
      if (hash01(cell, 71, seed) < 0.05) flowerSpots.push(cell * 8);
    }
  }

  const layers: Layer[] = [];
  const place = (
    spots: number[],
    texture: THREE.Texture,
    size: [number, number],
    colorA: string,
    colorB: string,
    lift: number,
  ): void => {
    if (spots.length === 0) return;
    const material = new THREE.MeshStandardMaterial({
      map: texture,
      // Low, because mipless minification still softens the alpha edge and a
      // high cut eats the blades away to speckle at this camera distance.
      alphaTest: 0.24,
      side: THREE.DoubleSide,
      roughness: 1,
      metalness: 0,
    });
    applyWind(material, time, 0.14, 1.6, 1.0);

    const mesh = new THREE.InstancedMesh(crossQuads(size[0], size[1]), material, spots.length);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    // Instanced grass moves in the shader; three cannot know its real bounds.
    mesh.frustumCulled = false;

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const tint = new THREE.Color();
    const a = new THREE.Color(colorA);
    const b = new THREE.Color(colorB);

    spots.forEach((packed, i) => {
      const cell = Math.floor(packed / 8);
      const k = packed % 8;
      const tx = cell % CONFIG.mapW;
      const tz = Math.floor(cell / CONFIG.mapW);
      const x = tx + hash01(cell, 100 + k, seed);
      const z = tz + hash01(cell, 200 + k, seed);
      const slope = terrain.slopeAt(x, z);
      // Steep ground is scree, not meadow.
      const s = (0.7 + hash01(cell, 300 + k, seed) * 0.7) * (1 - slope * 0.6);

      pos.set(x, terrain.heightAt(x, z) - lift, z);
      q.setFromAxisAngle(UP, hash01(cell, 400 + k, seed) * Math.PI);
      scl.set(s, s * (0.8 + hash01(cell, 500 + k, seed) * 0.6), s);
      m.compose(pos, q, scl);
      mesh.setMatrixAt(i, m);

      tint.copy(a).lerp(b, hash01(cell, 600 + k, seed));
      mesh.setColorAt(i, tint);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    layers.push({ mesh, texture });
  };

  // Wide and low: a clump, not a blade. Tall thin tufts at this camera angle
  // read as hatching over the ground rather than as grass.
  place(grassSpots, makeBladeTexture(), [0.6, 0.38], palette.flora.bladeLow, palette.flora.bladeHigh, 0.03);
  place(
    flowerSpots,
    makeFlowerTexture(palette.flora.flower),
    [0.44, 0.4],
    '#ffffff',
    '#e8e8e8',
    0.02,
  );
  return layers;
}

/** Three quads through the same axis: reads as a tuft from any angle. */
function crossQuads(width: number, height: number): THREE.BufferGeometry {
  const parts: Part[] = [];
  for (let i = 0; i < 3; i++) {
    const plane = new THREE.PlaneGeometry(width, height);
    plane.translate(0, height / 2, 0);
    plane.rotateY((i / 3) * Math.PI);
    parts.push({ geo: plane, color: '#ffffff' });
  }
  const geo = mergeParts(parts, true);

  // Point every normal at the sky. A cross-quad's true normals are horizontal,
  // so an overhead sun barely touches them and the whole meadow renders as dark
  // scratches on the ground. Lighting tufts as if they were ground is the
  // standard stylised-foliage cheat and it is the difference between grass and
  // pen scribble.
  const normals = geo.getAttribute('normal') as THREE.BufferAttribute;
  for (let i = 0; i < normals.count; i++) normals.setXYZ(i, 0, 1, 0);
  normals.needsUpdate = true;
  return geo;
}

// ----------------------------------------------------------------------- rocks

function buildRocks(params: FloraParams): Layer[] {
  const { tiles, seed, palette, terrain } = params;
  const spots: number[] = [];
  for (let tz = 0; tz < CONFIG.mapH; tz++) {
    for (let tx = 0; tx < CONFIG.mapW; tx++) {
      if (!plantable(tiles, tx, tz)) continue;
      const cell = tz * CONFIG.mapW + tx;
      const slope = terrain.slopeAt(tx + 0.5, tz + 0.5);
      const chance = 0.012 + slope * 0.22;
      if (hash01(cell, 900, seed) < chance) spots.push(cell);
    }
  }
  if (spots.length === 0) return [];

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    flatShading: true,
  });
  const geometry = mergeParts([{ geo: lumpySphere(0.34, seed ^ 0x51, 0.34), color: palette.flora.rock }]);
  const mesh = new THREE.InstancedMesh(geometry, material, spots.length);
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const tint = new THREE.Color();

  spots.forEach((cell, i) => {
    const x = (cell % CONFIG.mapW) + hash01(cell, 901, seed);
    const z = Math.floor(cell / CONFIG.mapW) + hash01(cell, 902, seed);
    const s = 0.5 + hash01(cell, 903, seed) * 1.3;
    pos.set(x, terrain.heightAt(x, z) - 0.12 * s, z);
    e.set(
      (hash01(cell, 904, seed) - 0.5) * 0.5,
      hash01(cell, 905, seed) * Math.PI * 2,
      (hash01(cell, 906, seed) - 0.5) * 0.5,
    );
    q.setFromEuler(e);
    scl.set(s, s * (0.5 + hash01(cell, 907, seed) * 0.5), s);
    m.compose(pos, q, scl);
    mesh.setMatrixAt(i, m);
    const v = 0.82 + hash01(cell, 908, seed) * 0.36;
    tint.setRGB(v, v, v * 0.98);
    mesh.setColorAt(i, tint);
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  return [{ mesh }];
}

// --------------------------------------------------------------------- helpers

function makeBladeTexture(): THREE.Texture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  // Blades are drawn white; the per-instance colour tints them. Few and fat:
  // thin blades vanish into alpha noise once the texture is minified.
  for (let i = 0; i < 5; i++) {
    const x = 8 + i * 12 + ((i * 13) % 4);
    const lean = ((i % 3) - 1) * 7;
    const height = 34 + ((i * 17) % 24);
    const grad = ctx.createLinearGradient(0, size, 0, size - height);
    // Near-white: the instance tint supplies the colour. Anything darker here
    // multiplies with the tint and the tufts read as ink scribbles.
    grad.addColorStop(0, 'rgba(228,228,228,1)');
    grad.addColorStop(1, 'rgba(255,255,255,1)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(x - 3.6, size);
    ctx.quadraticCurveTo(x + lean * 0.4, size - height * 0.6, x + lean, size - height);
    ctx.quadraticCurveTo(x + lean * 0.4 + 3.0, size - height * 0.6, x + 3.6, size);
    ctx.closePath();
    ctx.fill();
  }
  return canvasTexture(canvas);
}

function makeFlowerTexture(colors: string[]): THREE.Texture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  ctx.strokeStyle = '#7f9a5a';
  ctx.lineWidth = 2.4;
  for (let i = 0; i < 4; i++) {
    const x = 10 + i * 14;
    const top = 18 + ((i * 11) % 16);
    ctx.beginPath();
    ctx.moveTo(x, size);
    ctx.quadraticCurveTo(x + 3, size - 18, x, top);
    ctx.stroke();
    ctx.fillStyle = colors[i % colors.length]!;
    for (let p = 0; p < 5; p++) {
      const angle = (p / 5) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(x + Math.cos(angle) * 3.4, top + Math.sin(angle) * 3.4, 2.9, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return canvasTexture(canvas);
}

function canvasTexture(canvas: HTMLCanvasElement): THREE.Texture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  // No mip chain: averaging an alpha-cut blade with its transparent
  // surroundings drops most texels under the cut, and a field of grass turns
  // into a field of speckle.
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  return texture;
}
