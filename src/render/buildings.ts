import * as THREE from 'three';
import { hash01 } from '../core/noise';
import { CONFIG } from '../game/config';
import type { Building, Container } from '../game/types';
import { box, gableEnd, lumpySphere, mergeParts, type Part } from './geo';
import type { LocationPalette } from './palette';
import { shade } from './palette';
import type { Terrain } from './terrain';

/**
 * Houses.
 *
 * Buildings are **not** rendered from `Tile.Wall` any more. The generator
 * already hands us every footprint as a rectangle with a door on it, so this
 * builds actual architecture from that rectangle: a plinth, walls with punched
 * window and door openings, a pitched roof with eaves and a ridge, a chimney,
 * sometimes a porch, and a decay pass that boards things up. Tiles keep doing
 * collision, exactly as before.
 *
 * Each house is three merged geometries:
 *   - `shell` — plinth, floor, porch, interior clutter, rubble (always opaque)
 *   - `walls` — all four walls (fade to a ghost you can still read as a room)
 *   - `roof`  — roof and chimney (fade almost away)
 *
 * When the player steps inside, the last two fade over a quarter of a second.
 * The roof goes further than the walls: drop both to the same ghost and the
 * house reads as a bare floor slab instead of a room you are standing in.
 *
 * All four walls fade, not just the camera-side one — the camera can be swung
 * with the right mouse button, so there is no fixed near wall to single out.
 */

export interface VillageParams {
  buildings: Building[];
  containers: Container[];
  seed: number;
  palette: LocationPalette;
  terrain: Terrain;
}

export interface Village {
  group: THREE.Group;
  /** Centre of the house the player is standing in, for the interior light. */
  revealed: THREE.Vector3 | null;
  update(playerX: number, playerZ: number, dt: number): void;
  dispose(): void;
}

interface Fading {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  /** Opacity to reach when the player is inside. */
  target: number;
}

interface House {
  building: Building;
  centre: THREE.Vector3;
  fading: Fading[];
  reveal: number;
}

const WALL_T = 0.7;
const EAVE = 0.34;

type RoofKind = 'gable' | 'pyramid' | 'lean';

interface Style {
  storeys: 1 | 2;
  wallHeight: number;
  roof: RoofKind;
  pitch: number;
  windowSpacing: number;
  porch: boolean;
  chimney: boolean;
  wallIndex: number;
  roofIndex: number;
}

export function buildVillage(params: VillageParams): Village {
  const { buildings } = params;
  const group = new THREE.Group();
  const houses: House[] = [];

  const shellMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.92,
    metalness: 0,
  });

  for (const b of buildings) {
    // The base compound gets its own builder; its footprint is open ground.
    if (b.isBase) continue;
    const house = buildHouse(b, params, shellMaterial);
    group.add(house.group);
    houses.push(house.house);
  }

  const revealed = new THREE.Vector3();
  const village: Village = {
    group,
    revealed: null,
    update(playerX, playerZ, dt) {
      const k = Math.min(1, dt * 7);
      let inside: House | null = null;
      for (const h of houses) {
        const b = h.building;
        const within =
          playerX > b.x - 0.4 &&
          playerX < b.x + b.w + 0.4 &&
          playerZ > b.y - 0.4 &&
          playerZ < b.y + b.h + 0.4;
        if (within) inside = h;
        h.reveal += ((within ? 1 : 0) - h.reveal) * k;

        for (const part of h.fading) {
          const opacity = 1 - h.reveal * (1 - part.target);
          part.material.opacity = opacity;
          part.material.depthWrite = opacity > 0.9;
          part.mesh.castShadow = h.reveal < 0.5;
        }
      }
      if (inside) {
        village.revealed = revealed.copy(inside.centre);
      } else {
        village.revealed = null;
      }
    },
    dispose() {
      shellMaterial.dispose();
      group.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        obj.geometry.dispose();
        const m = obj.material;
        if (m !== shellMaterial) (m as THREE.Material).dispose();
      });
    },
  };

  return village;
}

// ---------------------------------------------------------------- one building

function buildHouse(
  b: Building,
  params: VillageParams,
  shellMaterial: THREE.MeshStandardMaterial,
): { group: THREE.Group; house: House } {
  const { palette, terrain, seed, containers } = params;
  const pal = palette.build;
  const cell = b.y * 1000 + b.x;
  const rand = (salt: number): number => hash01(cell, salt, seed);

  const W = b.w;
  const D = b.h;
  const short = Math.min(W, D);
  const style = pickStyle(short, rand, palette);
  const decay = Math.min(1, rand(20) * palette.decay * 2.2);

  const wall = pal.wall[style.wallIndex % pal.wall.length]!;
  const wallDark = shade(wall, -0.16);
  const roofColor = shade(pal.roof[style.roofIndex % pal.roof.length]!, -decay * 0.18);
  const trim = shade(pal.trim, -decay * 0.3);
  const glass = pal.glass;

  const shell: Part[] = [];
  const walls: Part[] = [];
  const roof: Part[] = [];

  // Plinth, sunk far enough that the graded pad never shows a seam.
  shell.push(box(W + 0.18, 0.5, D + 0.18, pal.stone, 0, 0.02, 0));
  // Interior floor, a touch above the terrain so it never z-fights.
  shell.push(box(W - WALL_T * 2, 0.06, D - WALL_T * 2, shade(pal.timber, 0.12), 0, 0.28, 0));

  const WH = style.wallHeight;
  const doorSide = sideOf(b);

  // All four walls fade together — the camera can be rotated, so any of them
  // can end up being the one in the way.
  addWall(walls, {
    length: W,
    height: WH,
    style,
    wall,
    wallDark,
    trim,
    glass,
    decay,
    rand,
    salt: 100,
    door: doorSide === 'north' ? doorOffset(b, 'north') : null,
    matrix: place(0, 0, -D / 2 + WALL_T / 2, 0),
  });
  addWall(walls, {
    length: W,
    height: WH,
    style,
    wall,
    wallDark,
    trim,
    glass,
    decay,
    rand,
    salt: 200,
    door: doorSide === 'south' ? doorOffset(b, 'south') : null,
    matrix: place(0, 0, D / 2 - WALL_T / 2, Math.PI),
  });
  addWall(walls, {
    length: D - WALL_T * 2,
    height: WH,
    style,
    wall,
    wallDark,
    trim,
    glass,
    decay,
    rand,
    salt: 300,
    door: doorSide === 'west' ? doorOffset(b, 'west') : null,
    matrix: place(-W / 2 + WALL_T / 2, 0, 0, Math.PI / 2),
  });
  addWall(walls, {
    length: D - WALL_T * 2,
    height: WH,
    style,
    wall,
    wallDark,
    trim,
    glass,
    decay,
    rand,
    salt: 400,
    door: doorSide === 'east' ? doorOffset(b, 'east') : null,
    matrix: place(W / 2 - WALL_T / 2, 0, 0, -Math.PI / 2),
  });

  addRoof(roof, W, D, WH, style, roofColor, trim, pal.roofRidge);

  if (style.chimney) {
    const cx = (W / 2 - 0.75) * (rand(31) > 0.5 ? 1 : -1);
    const cz = (D / 2 - 0.8) * (rand(32) > 0.5 ? 1 : -1);
    const top = WH + roofRise(W, D, style) + 0.55;
    roof.push(box(0.46, top, 0.46, pal.stone, cx, top / 2, cz));
    roof.push(box(0.6, 0.14, 0.6, shade(pal.stone, -0.25), cx, top + 0.07, cz));
  }

  if (style.porch && doorSide) addPorch(shell, b, doorSide, W, D, pal.timber, roofColor);

  addInterior(shell, b, W, D, pal, containers, rand);

  if (decay > 0.45) addRubble(shell, W, D, pal.stone, rand, decay);

  const padY = terrain.heightAt(b.x + W / 2, b.y + D / 2);
  const group = new THREE.Group();
  group.position.set(b.x + W / 2, padY, b.y + D / 2);

  const shellMesh = new THREE.Mesh(mergeParts(shell), shellMaterial);
  shellMesh.castShadow = true;
  shellMesh.receiveShadow = true;
  group.add(shellMesh);

  // Walls hold on to more of themselves than the roof does, so a revealed
  // house still reads as a room rather than a slab with furniture on it.
  const fading = [
    { parts: walls, target: 0.42, roughness: 0.92 },
    { parts: roof, target: 0.1, roughness: 0.9 },
  ].map(({ parts, target, roughness }) => {
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness,
      metalness: 0,
      transparent: true,
      opacity: 1,
      depthWrite: true,
    });
    const mesh = new THREE.Mesh(mergeParts(parts), material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return { mesh, material, target };
  });

  return {
    group,
    house: {
      building: b,
      centre: new THREE.Vector3(b.x + W / 2, padY + 1.3, b.y + D / 2),
      fading,
      reveal: 0,
    },
  };
}

function pickStyle(short: number, rand: (s: number) => number, palette: LocationPalette): Style {
  const roll = rand(10);
  const canBeTall = short >= 6;
  if (short <= 4) {
    return {
      storeys: 1,
      wallHeight: 2.1,
      roof: roll < 0.35 ? 'lean' : 'gable',
      pitch: 0.5,
      windowSpacing: 2.4,
      porch: false,
      chimney: roll > 0.6,
      wallIndex: Math.floor(rand(11) * 5),
      roofIndex: Math.floor(rand(12) * 4),
    };
  }
  if (canBeTall && roll > 0.62) {
    return {
      storeys: 2,
      wallHeight: 4.0,
      roof: roll > 0.86 ? 'pyramid' : 'gable',
      pitch: 0.62,
      windowSpacing: 2.1,
      porch: rand(13) > 0.5,
      chimney: true,
      wallIndex: Math.floor(rand(11) * 5),
      roofIndex: Math.floor(rand(12) * 4),
    };
  }
  if (roll > 0.4 && short >= 5) {
    // Barn: tall, steep, and short on windows.
    return {
      storeys: 1,
      wallHeight: 3.1,
      roof: 'gable',
      pitch: 0.85,
      windowSpacing: 4.5,
      porch: false,
      chimney: false,
      wallIndex: 4,
      roofIndex: Math.floor(rand(12) * 4),
    };
  }
  return {
    storeys: 1,
    wallHeight: 2.45,
    roof: 'gable',
    pitch: 0.6,
    windowSpacing: 2.2,
    porch: rand(13) > 0.45,
    chimney: rand(14) > 0.35,
    wallIndex: Math.floor(rand(11) * 5),
    roofIndex: Math.floor(rand(12) * palette.build.roof.length),
  };
}

// ------------------------------------------------------------------ wall panel

type Side = 'north' | 'south' | 'east' | 'west';

function sideOf(b: Building): Side | null {
  const d = b.door;
  if (d.dy === -1) return 'north';
  if (d.dy === 1) return 'south';
  if (d.dx === -1) return 'west';
  if (d.dx === 1) return 'east';
  return null;
}

/** Where the door sits along its wall, in local wall coordinates. */
function doorOffset(b: Building, side: Side): number {
  if (side === 'north') return b.door.x + 0.5 - (b.x + b.w / 2);
  if (side === 'south') return -(b.door.x + 0.5 - (b.x + b.w / 2));
  if (side === 'west') return -(b.door.y + 0.5 - (b.y + b.h / 2));
  return b.door.y + 0.5 - (b.y + b.h / 2);
}

function place(x: number, y: number, z: number, rotY: number): THREE.Matrix4 {
  return new THREE.Matrix4()
    .makeRotationY(rotY)
    .premultiply(new THREE.Matrix4().makeTranslation(x, y, z));
}

interface WallSpec {
  length: number;
  height: number;
  style: Style;
  wall: string;
  wallDark: string;
  trim: string;
  glass: string;
  decay: number;
  rand: (salt: number) => number;
  salt: number;
  /** Offset of the door along this wall, or null if the door is elsewhere. */
  door: number | null;
  matrix: THREE.Matrix4;
}

interface Opening {
  u0: number;
  u1: number;
  y0: number;
  y1: number;
  kind: 'window' | 'door';
}

/**
 * A wall built as solid columns between openings, with a course under and over
 * each one. No CSG, no shader tricks — just the way a bricklayer would do it.
 */
function addWall(out: Part[], spec: WallSpec): void {
  const { length: L, height: H, style, wall, wallDark, trim, glass, decay, rand, salt } = spec;
  if (L <= 0.1) return;
  const parts: Part[] = [];
  const T = WALL_T;

  const openings: Opening[] = [];
  if (spec.door !== null) {
    openings.push({ u0: spec.door - 0.55, u1: spec.door + 0.55, y0: 0, y1: 2.05, kind: 'door' });
  }

  const bands = style.storeys === 2 ? [[1.0, 1.95] as const, [2.6, 3.5] as const] : [[0.95, 1.8] as const];
  const count = Math.max(0, Math.floor((L - 0.9) / style.windowSpacing));
  for (let band = 0; band < bands.length; band++) {
    const [y0, y1] = bands[band]!;
    if (y1 > H - 0.2) continue;
    for (let i = 0; i < count; i++) {
      const u = -L / 2 + (L / count) * (i + 0.5);
      const half = 0.42;
      const clash = openings.some(
        (o) => o.kind === 'door' && u + half > o.u0 - 0.25 && u - half < o.u1 + 0.25,
      );
      if (clash) continue;
      if (rand(salt + band * 17 + i) < 0.12) continue; // a blank bay here and there
      openings.push({ u0: u - half, u1: u + half, y0, y1, kind: 'window' });
    }
  }

  openings.sort((a, b) => a.u0 - b.u0);

  // Solid columns in the gaps between openings, full height.
  const edges: number[] = [-L / 2];
  const spans: [number, number][] = [];
  for (const o of openings) {
    const last = edges[edges.length - 1]!;
    if (o.u0 > last) spans.push([last, o.u0]);
    edges.push(Math.max(last, o.u1));
  }
  const tail = edges[edges.length - 1]!;
  if (tail < L / 2) spans.push([tail, L / 2]);

  for (const [a, c] of spans) {
    const w = c - a;
    if (w <= 0.001) continue;
    parts.push(box(w, H, T, wall, (a + c) / 2, H / 2, 0));
  }

  // Courses under and over each opening, plus the joinery.
  for (const o of openings) {
    const w = o.u1 - o.u0;
    const u = (o.u0 + o.u1) / 2;
    if (o.y0 > 0.01) parts.push(box(w, o.y0, T, wall, u, o.y0 / 2, 0));
    if (o.y1 < H) parts.push(box(w, H - o.y1, T, wall, u, (H + o.y1) / 2, 0));

    if (o.kind === 'window') {
      const boarded = decay > 0.5 && rand(salt + 900 + Math.round(u * 10)) < decay;
      if (boarded) {
        for (let p = 0; p < 3; p++) {
          const y = o.y0 + ((p + 0.5) / 3) * (o.y1 - o.y0);
          const tilt = (rand(salt + 950 + p) - 0.5) * 0.22;
          // Rotate about the plank's own centre, then move it into place.
          const plank = box(w + 0.16, 0.16, 0.1, shade(wallDark, 0.05));
          plank.geo.rotateZ(tilt);
          plank.geo.translate(u, y, -T / 2 - 0.06);
          parts.push(plank);
        }
      } else {
        parts.push(box(w - 0.08, o.y1 - o.y0 - 0.08, 0.06, glass, u, (o.y0 + o.y1) / 2, -T / 2 + 0.1));
        // Frame: two jambs, a head, and a sill that stands proud of the wall.
        parts.push(box(0.09, o.y1 - o.y0, 0.12, trim, o.u0 + 0.045, (o.y0 + o.y1) / 2, -T / 2 - 0.02));
        parts.push(box(0.09, o.y1 - o.y0, 0.12, trim, o.u1 - 0.045, (o.y0 + o.y1) / 2, -T / 2 - 0.02));
        parts.push(box(w, 0.1, 0.14, trim, u, o.y1 - 0.05, -T / 2 - 0.03));
      }
      parts.push(box(w + 0.22, 0.09, 0.2, trim, u, o.y0 - 0.04, -T / 2 - 0.05));
    } else {
      // Door: leaf, frame, threshold, handle.
      parts.push(box(w - 0.16, o.y1 - 0.1, 0.09, shade(trim, -0.55), u, (o.y1 - 0.1) / 2, -T / 2 + 0.08));
      parts.push(box(0.1, o.y1, 0.16, trim, o.u0 + 0.05, o.y1 / 2, -T / 2 - 0.02));
      parts.push(box(0.1, o.y1, 0.16, trim, o.u1 - 0.05, o.y1 / 2, -T / 2 - 0.02));
      parts.push(box(w, 0.12, 0.16, trim, u, o.y1 - 0.06, -T / 2 - 0.02));
      parts.push(box(w + 0.3, 0.1, 0.5, shade(trim, -0.4), u, 0.05, -T / 2 - 0.2));
      parts.push(box(0.08, 0.08, 0.08, '#d8c06a', u + w * 0.28, 1.05, -T / 2 + 0.02));
    }
  }

  // A weather course along the top so the roof does not sit on a raw edge.
  parts.push(box(L + 0.12, 0.14, T + 0.12, shade(wallDark, 0.1), 0, H - 0.07, 0));

  for (const p of parts) p.geo.applyMatrix4(spec.matrix);
  out.push(...parts);
}

// ------------------------------------------------------------------------ roof

function roofRise(W: number, D: number, style: Style): number {
  if (style.roof === 'lean') return Math.min(1.1, W * 0.16);
  const short = Math.min(W, D);
  return Math.min(2.1, (short / 2 + EAVE) * style.pitch);
}

function addRoof(
  out: Part[],
  W: number,
  D: number,
  WH: number,
  style: Style,
  roofColor: string,
  trim: string,
  ridgeColor: string,
): void {
  const rise = roofRise(W, D, style);
  const thick = 0.16;

  if (style.roof === 'pyramid') {
    const cone = new THREE.ConeGeometry(Math.SQRT1_2, rise * 1.25, 4);
    cone.rotateY(Math.PI / 4);
    cone.scale(W + EAVE * 2, 1, D + EAVE * 2);
    cone.translate(0, WH + (rise * 1.25) / 2, 0);
    out.push({ geo: cone, color: roofColor });
    out.push(box(W + EAVE * 2.2, 0.12, D + EAVE * 2.2, trim, 0, WH + 0.06, 0));
    return;
  }

  if (style.roof === 'lean') {
    const span = D + EAVE * 2;
    const slope = Math.atan2(rise, span);
    const len = Math.hypot(span, rise);
    const slab = new THREE.BoxGeometry(W + EAVE * 2, thick, len);
    slab.rotateX(slope);
    slab.translate(0, WH + rise / 2 + thick, 0);
    out.push({ geo: slab, color: roofColor });
    out.push(box(W + EAVE * 2.2, rise, 0.14, roofColor, 0, WH + rise / 2, -D / 2 - EAVE));
    return;
  }

  // Gable. The ridge runs along whichever axis is longer.
  const alongX = W >= D;
  const ridgeLen = (alongX ? W : D) + EAVE * 2;
  const halfSpan = (alongX ? D : W) / 2 + EAVE;
  const slope = Math.atan2(rise, halfSpan);
  const slabLen = Math.hypot(halfSpan, rise);

  for (const dir of [1, -1]) {
    const slab = new THREE.BoxGeometry(ridgeLen, thick, slabLen);
    slab.rotateX(dir * slope);
    slab.translate(0, WH + rise / 2, (dir * halfSpan) / 2);
    if (!alongX) slab.rotateY(Math.PI / 2);
    out.push({ geo: slab, color: roofColor });

    // Fascia along the eave.
    const fascia = new THREE.BoxGeometry(ridgeLen, 0.18, 0.1);
    fascia.translate(0, WH - 0.04, dir * halfSpan);
    if (!alongX) fascia.rotateY(Math.PI / 2);
    out.push({ geo: fascia, color: trim });
  }

  // Ridge cap.
  const cap = new THREE.BoxGeometry(ridgeLen, 0.16, 0.3);
  cap.translate(0, WH + rise, 0);
  if (!alongX) cap.rotateY(Math.PI / 2);
  out.push({ geo: cap, color: ridgeColor });

  // Gable ends close the triangles.
  for (const dir of [1, -1]) {
    const end = gableEnd(halfSpan * 2 - EAVE * 2, rise, WALL_T * 0.6, roofColor);
    end.geo.translate(0, WH, 0);
    if (alongX) {
      end.geo.rotateY(Math.PI / 2);
      end.geo.translate((dir * W) / 2 - dir * 0.02, 0, 0);
    } else {
      end.geo.translate(0, 0, (dir * D) / 2 - dir * 0.02);
    }
    out.push(end);
  }
}

// ----------------------------------------------------------- porch & interior

function addPorch(
  out: Part[],
  b: Building,
  side: Side,
  W: number,
  D: number,
  timber: string,
  roofColor: string,
): void {
  const depth = 1.0;
  const width = 2.0;
  const height = 2.15;
  const u = doorOffset(b, side);
  const parts: Part[] = [];

  parts.push(box(width + 0.3, 0.16, depth + 0.2, shade(timber, -0.2), u, 0.16, -depth / 2));
  for (const dx of [-width / 2 + 0.14, width / 2 - 0.14]) {
    parts.push(box(0.14, height, 0.14, timber, u + dx, height / 2, -depth + 0.12));
  }
  parts.push(box(width + 0.4, 0.14, depth + 0.35, roofColor, u, height + 0.06, -depth / 2 + 0.08));
  parts.push(box(width + 0.4, 0.12, 0.1, shade(timber, 0.15), u, height - 0.02, -depth - 0.08));

  const rot =
    side === 'north' ? 0 : side === 'south' ? Math.PI : side === 'west' ? -Math.PI / 2 : Math.PI / 2;
  const offset =
    side === 'north'
      ? new THREE.Matrix4().makeTranslation(0, 0, -D / 2)
      : side === 'south'
        ? new THREE.Matrix4().makeTranslation(0, 0, D / 2)
        : side === 'west'
          ? new THREE.Matrix4().makeTranslation(-W / 2, 0, 0)
          : new THREE.Matrix4().makeTranslation(W / 2, 0, 0);
  const m = new THREE.Matrix4().makeRotationY(rot).premultiply(offset);
  for (const p of parts) p.geo.applyMatrix4(m);
  out.push(...parts);
}

/** Furniture hugging the walls, so a looted room is a room and not a floor. */
function addInterior(
  out: Part[],
  b: Building,
  W: number,
  D: number,
  pal: LocationPalette['build'],
  containers: Container[],
  rand: (salt: number) => number,
): void {
  const inner = { w: W - WALL_T * 2, d: D - WALL_T * 2 };
  if (inner.w < 1.2 || inner.d < 1.2) return;

  const U = CONFIG.tile;
  const occupied = containers
    .filter(
      (c) =>
        c.pos.x / U > b.x && c.pos.x / U < b.x + W && c.pos.y / U > b.y && c.pos.y / U < b.y + D,
    )
    .map((c) => ({ x: c.pos.x / U - (b.x + W / 2), z: c.pos.y / U - (b.y + D / 2) }));

  const free = (x: number, z: number): boolean =>
    occupied.every((o) => Math.hypot(o.x - x, o.z - z) > 0.8);

  const wood = pal.timber;
  const cloth = shade(pal.trim, -0.35);
  const items: (() => void)[] = [];

  // Shelving along the back wall.
  items.push(() => {
    const x = 0;
    const z = -inner.d / 2 + 0.22;
    if (!free(x, z)) return;
    out.push(box(Math.min(2.2, inner.w * 0.6), 1.3, 0.34, wood, x, 0.95, z));
    out.push(box(Math.min(2.2, inner.w * 0.6) - 0.1, 0.06, 0.3, shade(wood, 0.2), x, 1.0, z));
    out.push(box(Math.min(2.2, inner.w * 0.6) - 0.1, 0.06, 0.3, shade(wood, 0.2), x, 1.42, z));
  });

  // A table with a stool.
  items.push(() => {
    const x = inner.w * 0.18;
    const z = inner.d * 0.14;
    if (!free(x, z)) return;
    out.push(box(1.0, 0.09, 0.7, shade(wood, 0.14), x, 0.98, z));
    for (const dx of [-0.42, 0.42]) {
      for (const dz of [-0.28, 0.28]) {
        out.push(box(0.09, 0.66, 0.09, wood, x + dx, 0.63, z + dz));
      }
    }
    out.push(box(0.36, 0.08, 0.36, wood, x - 0.85, 0.78, z + 0.1));
  });

  // A bed against the side wall.
  items.push(() => {
    const x = -inner.w / 2 + 0.5;
    const z = inner.d * 0.2;
    if (!free(x, z)) return;
    out.push(box(0.9, 0.34, 1.8, wood, x, 0.47, z));
    out.push(box(0.86, 0.16, 1.7, cloth, x, 0.7, z));
    out.push(box(0.8, 0.14, 0.4, shade(cloth, 0.3), x, 0.82, z - 0.62));
  });

  // Crates in a corner.
  items.push(() => {
    const x = inner.w / 2 - 0.4;
    const z = -inner.d / 2 + 0.4;
    if (!free(x, z)) return;
    out.push(box(0.55, 0.5, 0.55, shade(wood, -0.1), x, 0.55, z));
    out.push(box(0.42, 0.4, 0.42, shade(wood, 0.05), x - 0.1, 1.0, z + 0.08));
  });

  items.forEach((make, i) => {
    if (rand(600 + i) < 0.25) return;
    make();
  });
}

function addRubble(
  out: Part[],
  W: number,
  D: number,
  stone: string,
  rand: (salt: number) => number,
  decay: number,
): void {
  const count = Math.round(2 + decay * 5);
  for (let i = 0; i < count; i++) {
    const angle = rand(700 + i) * Math.PI * 2;
    const x = Math.cos(angle) * (W / 2 + 0.3);
    const z = Math.sin(angle) * (D / 2 + 0.3);
    const s = 0.16 + rand(750 + i) * 0.22;
    const geo = lumpySphere(s, 400 + i, 0.4);
    geo.scale(1.3, 0.55, 1.1);
    geo.translate(x, s * 0.4, z);
    out.push({ geo, color: shade(stone, (rand(780 + i) - 0.5) * 0.3) });
  }
}
