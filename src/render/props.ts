import * as THREE from 'three';
import { hash01 } from '../core/noise';
import { CONFIG } from '../game/config';
import { Tile } from '../game/types';
import { box, cyl, lumpySphere, mergeParts, type Part } from './geo';
import type { LocationPalette } from './palette';
import { shade } from './palette';
import type { Terrain } from './terrain';

/**
 * Roadside clutter: poles with sagging wires, streetlights, dead cars, and the
 * small junk that accumulates where people lived. Placement keys off the road
 * tiles the generator already carved, so this follows the settlement's shape
 * for free.
 *
 * This is the layer that turns "grass with boxes on it" into somewhere.
 */

export interface PropsParams {
  tiles: Uint8Array;
  seed: number;
  palette: LocationPalette;
  terrain: Terrain;
  baseX: number;
  baseZ: number;
}

export interface Props {
  group: THREE.Group;
  update(darkness: number): void;
  dispose(): void;
}

interface Verge {
  tx: number;
  tz: number;
  /** 'h' when the road runs east–west past this tile. */
  axis: 'h' | 'v';
  /** True on the north/west verge. Poles use one side only. */
  near: boolean;
}

export function buildProps(params: PropsParams): Props {
  const { tiles, seed, palette, terrain, baseX, baseZ } = params;
  const group = new THREE.Group();
  const pal = palette.build;

  const verges = collectVerges(tiles);
  const poles: Verge[] = [];
  const lights: Verge[] = [];

  for (const v of verges) {
    // One side of the road only, at wide spacing. Both sides at close spacing
    // buries the map in posts and their shadows.
    if (!v.near) continue;
    const along = v.axis === 'h' ? v.tx : v.tz;
    const across = v.axis === 'h' ? v.tz : v.tx;
    const phase = (across * 5) % 17;
    if (along % 17 !== phase) continue;
    if (Math.hypot(v.tx - baseX, v.tz - baseZ) < CONFIG.base.radiusTiles + 1.5) continue;
    if (hash01(v.tz * CONFIG.mapW + v.tx, 3, seed) < 0.34) lights.push(v);
    else poles.push(v);
  }

  const disposables: THREE.Object3D[] = [];

  // ---- telephone poles ----------------------------------------------------
  const woodMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.95,
    metalness: 0,
  });
  if (poles.length > 0) {
    const geo = mergeParts([
      cyl(0.09, 0.13, 5.4, shade(pal.timber, -0.25), 0, 2.7, 0, 6),
      box(1.5, 0.11, 0.11, shade(pal.timber, -0.15), 0, 4.9, 0),
      box(1.1, 0.09, 0.09, shade(pal.timber, -0.15), 0, 4.5, 0),
      box(0.1, 0.5, 0.1, shade(pal.timber, -0.3), 0, 4.7, 0),
    ]);
    const mesh = new THREE.InstancedMesh(geo, woodMaterial, poles.length);
    mesh.castShadow = true;
    placeAll(mesh, poles, terrain, seed, 0.9, 1.1);
    group.add(mesh);
    disposables.push(mesh);
  }

  // ---- streetlights -------------------------------------------------------
  const lampMaterial = new THREE.MeshStandardMaterial({
    color: '#ffe6b8',
    emissive: new THREE.Color('#ffd79a'),
    emissiveIntensity: 0.1,
    roughness: 1,
  });
  if (lights.length > 0) {
    const geo = mergeParts([
      cyl(0.07, 0.11, 4.4, pal.metal, 0, 2.2, 0, 6),
      box(0.09, 0.09, 0.9, pal.metal, 0, 4.35, 0.42),
      box(0.34, 0.14, 0.5, shade(pal.metal, -0.2), 0, 4.24, 0.82),
    ]);
    const mesh = new THREE.InstancedMesh(
      geo,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.4 }),
      lights.length,
    );
    mesh.castShadow = true;
    placeAll(mesh, lights, terrain, seed, 0.95, 1.05);
    group.add(mesh);
    disposables.push(mesh);

    const bulbs = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.26, 0.06, 0.4),
      lampMaterial,
      lights.length,
    );
    placeAll(bulbs, lights, terrain, seed, 0.95, 1.05, (m, scale) => {
      m.multiply(new THREE.Matrix4().makeTranslation(0, 4.15 / scale, 0.82));
    });
    group.add(bulbs);
    disposables.push(bulbs);
  }

  // ---- wires --------------------------------------------------------------
  const wire = buildWires([...poles, ...lights], terrain, seed);
  if (wire) {
    group.add(wire);
    disposables.push(wire);
  }

  // ---- dead cars ----------------------------------------------------------
  const cars = collectCars(tiles, seed, baseX, baseZ);
  if (cars.length > 0) {
    const mesh = new THREE.InstancedMesh(
      carGeometry(pal),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.35 }),
      cars.length,
    );
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3(1, 1, 1);
    const tint = new THREE.Color();
    cars.forEach((car, i) => {
      const y = terrain.heightAt(car.x, car.z);
      q.setFromAxisAngle(UP, car.angle);
      m.compose(pos.set(car.x, y, car.z), q, scl);
      mesh.setMatrixAt(i, m);
      tint.setHSL(hash01(i, 12, seed), 0.35, 0.42 + hash01(i, 13, seed) * 0.2);
      mesh.setColorAt(i, tint);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    group.add(mesh);
    disposables.push(mesh);
  }

  // ---- small junk ---------------------------------------------------------
  const junkKinds = [barrelGeometry(pal), crateGeometry(pal), tyreGeometry()];
  const junkSpots: Verge[][] = [[], [], []];
  for (const v of verges) {
    const cell = v.tz * CONFIG.mapW + v.tx;
    if (hash01(cell, 21, seed) > 0.055) continue;
    junkSpots[Math.floor(hash01(cell, 22, seed) * 3)]!.push(v);
  }
  junkKinds.forEach((geo, i) => {
    const spots = junkSpots[i]!;
    if (spots.length === 0) {
      geo.dispose();
      return;
    }
    const mesh = new THREE.InstancedMesh(
      geo,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.1 }),
      spots.length,
    );
    mesh.castShadow = true;
    placeAll(mesh, spots, terrain, seed, 0.8, 1.2);
    group.add(mesh);
    disposables.push(mesh);
  });

  return {
    group,
    update(darkness) {
      lampMaterial.emissiveIntensity = 0.08 + darkness * 2.6;
    },
    dispose() {
      for (const obj of disposables) {
        if (obj instanceof THREE.InstancedMesh) {
          obj.geometry.dispose();
          (obj.material as THREE.Material).dispose();
        } else if (obj instanceof THREE.LineSegments) {
          obj.geometry.dispose();
          (obj.material as THREE.Material).dispose();
        }
      }
      woodMaterial.dispose();
      lampMaterial.dispose();
    },
  };
}

const UP = new THREE.Vector3(0, 1, 0);

// ------------------------------------------------------------------ placement

function collectVerges(tiles: Uint8Array): Verge[] {
  const out: Verge[] = [];
  const at = (tx: number, tz: number): number => {
    if (tx < 0 || tz < 0 || tx >= CONFIG.mapW || tz >= CONFIG.mapH) return -1;
    return tiles[tz * CONFIG.mapW + tx]!;
  };
  for (let tz = 0; tz < CONFIG.mapH; tz++) {
    for (let tx = 0; tx < CONFIG.mapW; tx++) {
      if (at(tx, tz) !== Tile.Grass) continue;
      const northSouth = at(tx, tz - 1) === Tile.Road || at(tx, tz + 1) === Tile.Road;
      const eastWest = at(tx - 1, tz) === Tile.Road || at(tx + 1, tz) === Tile.Road;
      if (!northSouth && !eastWest) continue;
      const axis = northSouth ? 'h' : 'v';
      const near = axis === 'h' ? at(tx, tz + 1) === Tile.Road : at(tx + 1, tz) === Tile.Road;
      out.push({ tx, tz, axis, near });
    }
  }
  return out;
}

function placeAll(
  mesh: THREE.InstancedMesh,
  spots: Verge[],
  terrain: Terrain,
  seed: number,
  minScale: number,
  maxScale: number,
  after?: (m: THREE.Matrix4, scale: number) => void,
): void {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const tint = new THREE.Color();

  spots.forEach((v, i) => {
    const cell = v.tz * CONFIG.mapW + v.tx;
    const x = v.tx + 0.3 + hash01(cell, 30, seed) * 0.4;
    const z = v.tz + 0.3 + hash01(cell, 31, seed) * 0.4;
    const s = minScale + hash01(cell, 32, seed) * (maxScale - minScale);
    q.setFromAxisAngle(UP, v.axis === 'h' ? 0 : Math.PI / 2);
    m.compose(pos.set(x, terrain.heightAt(x, z), z), q, scl.set(s, s, s));
    if (after) after(m, s);
    mesh.setMatrixAt(i, m);
    const g = 0.86 + hash01(cell, 33, seed) * 0.28;
    tint.setRGB(g, g, g);
    mesh.setColorAt(i, tint);
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}

/** Catenary spans between neighbouring poles on the same run. */
function buildWires(poles: Verge[], terrain: Terrain, seed: number): THREE.LineSegments | null {
  const rows = new Map<string, Verge[]>();
  for (const p of poles) {
    const key = p.axis === 'h' ? `h${p.tz}` : `v${p.tx}`;
    const list = rows.get(key) ?? [];
    list.push(p);
    rows.set(key, list);
  }

  const points: number[] = [];
  const SEGMENTS = 6;
  for (const [key, list] of rows) {
    const horizontal = key.startsWith('h');
    list.sort((a, b) => (horizontal ? a.tx - b.tx : a.tz - b.tz));
    for (let i = 0; i + 1 < list.length; i++) {
      const a = list[i]!;
      const b = list[i + 1]!;
      const gap = horizontal ? b.tx - a.tx : b.tz - a.tz;
      if (gap > 22) continue;

      const ax = a.tx + 0.3 + hash01(a.tz * CONFIG.mapW + a.tx, 30, seed) * 0.4;
      const az = a.tz + 0.3 + hash01(a.tz * CONFIG.mapW + a.tx, 31, seed) * 0.4;
      const bx = b.tx + 0.3 + hash01(b.tz * CONFIG.mapW + b.tx, 30, seed) * 0.4;
      const bz = b.tz + 0.3 + hash01(b.tz * CONFIG.mapW + b.tx, 31, seed) * 0.4;
      const ay = terrain.heightAt(ax, az) + 4.7;
      const by = terrain.heightAt(bx, bz) + 4.7;
      const sag = 0.06 * gap;

      let px = ax;
      let py = ay;
      let pz = az;
      for (let s = 1; s <= SEGMENTS; s++) {
        const t = s / SEGMENTS;
        const x = ax + (bx - ax) * t;
        const z = az + (bz - az) * t;
        const y = ay + (by - ay) * t - Math.sin(t * Math.PI) * sag;
        points.push(px, py, pz, x, y, z);
        px = x;
        py = y;
        pz = z;
      }
    }
  }
  if (points.length === 0) return null;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  return new THREE.LineSegments(
    geometry,
    new THREE.LineBasicMaterial({ color: '#232830', transparent: true, opacity: 0.75 }),
  );
}

function collectCars(
  tiles: Uint8Array,
  seed: number,
  baseX: number,
  baseZ: number,
): { x: number; z: number; angle: number }[] {
  const out: { x: number; z: number; angle: number }[] = [];
  const at = (tx: number, tz: number): number => {
    if (tx < 0 || tz < 0 || tx >= CONFIG.mapW || tz >= CONFIG.mapH) return -1;
    return tiles[tz * CONFIG.mapW + tx]!;
  };
  for (let tz = 1; tz < CONFIG.mapH - 1; tz++) {
    for (let tx = 1; tx < CONFIG.mapW - 1; tx++) {
      if (at(tx, tz) !== Tile.Road) continue;
      const cell = tz * CONFIG.mapW + tx;
      if (hash01(cell, 41, seed) > 0.012) continue;
      if (Math.hypot(tx - baseX, tz - baseZ) < CONFIG.base.radiusTiles + 2) continue;
      const horizontal = at(tx - 1, tz) === Tile.Road && at(tx + 1, tz) === Tile.Road;
      // Abandoned, not parked: everything is a few degrees off true.
      const skew = (hash01(cell, 42, seed) - 0.5) * 0.7;
      out.push({
        x: tx + 0.5,
        z: tz + 0.5,
        angle: (horizontal ? Math.PI / 2 : 0) + skew,
      });
    }
  }
  return out;
}

// ------------------------------------------------------------------ archetypes

function carGeometry(pal: LocationPalette['build']): THREE.BufferGeometry {
  const parts: Part[] = [];
  const rust = shade(pal.metal, -0.25);
  parts.push(box(1.5, 0.5, 3.1, '#ffffff', 0, 0.62, 0));
  parts.push(box(1.36, 0.5, 1.5, shade('#ffffff', -0.25), 0, 1.06, -0.1));
  parts.push(box(1.38, 0.34, 0.06, pal.glass, 0, 1.08, 0.66));
  parts.push(box(0.06, 0.34, 1.4, pal.glass, 0.69, 1.08, -0.1));
  parts.push(box(0.06, 0.34, 1.4, pal.glass, -0.69, 1.08, -0.1));
  parts.push(box(1.55, 0.14, 0.3, rust, 0, 0.62, 1.5));
  parts.push(box(1.55, 0.14, 0.3, rust, 0, 0.62, -1.5));
  for (const dx of [-0.76, 0.76]) {
    for (const dz of [-1.05, 1.05]) {
      const wheel = new THREE.CylinderGeometry(0.34, 0.34, 0.22, 8);
      wheel.rotateZ(Math.PI / 2);
      wheel.translate(dx, 0.32, dz);
      parts.push({ geo: wheel, color: '#1e2024' });
    }
  }
  return mergeParts(parts);
}

function barrelGeometry(pal: LocationPalette['build']): THREE.BufferGeometry {
  return mergeParts([
    cyl(0.3, 0.3, 0.86, shade(pal.metal, -0.1), 0, 0.43, 0, 10),
    cyl(0.32, 0.32, 0.08, shade(pal.metal, 0.15), 0, 0.28, 0, 10),
    cyl(0.32, 0.32, 0.08, shade(pal.metal, 0.15), 0, 0.6, 0, 10),
    cyl(0.29, 0.29, 0.05, shade(pal.metal, -0.35), 0, 0.87, 0, 10),
  ]);
}

function crateGeometry(pal: LocationPalette['build']): THREE.BufferGeometry {
  const parts: Part[] = [
    box(0.62, 0.56, 0.62, pal.timber, 0, 0.28, 0),
    box(0.66, 0.08, 0.66, shade(pal.timber, 0.18), 0, 0.15, 0),
    box(0.66, 0.08, 0.66, shade(pal.timber, 0.18), 0, 0.44, 0),
  ];
  const lid = box(0.5, 0.44, 0.5, shade(pal.timber, -0.12), 0, 0, 0);
  lid.geo.rotateY(0.6);
  lid.geo.translate(0.14, 0.78, -0.1);
  parts.push(lid);
  return mergeParts(parts);
}

function tyreGeometry(): THREE.BufferGeometry {
  const parts: Part[] = [];
  for (let i = 0; i < 3; i++) {
    const tyre = new THREE.TorusGeometry(0.3, 0.11, 5, 10);
    tyre.rotateX(Math.PI / 2);
    tyre.translate((i % 2) * 0.06, 0.12 + i * 0.2, (i % 2) * -0.05);
    parts.push({ geo: tyre, color: '#26282c' });
  }
  const stone = lumpySphere(0.16, 88, 0.3);
  stone.translate(0.42, 0.1, 0.22);
  parts.push({ geo: stone, color: '#6f6a62' });
  return mergeParts(parts);
}
