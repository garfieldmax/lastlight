import * as THREE from 'three';
import { hash01 } from '../core/noise';
import { CONFIG } from '../game/config';
import { Tile } from '../game/types';
import { box, cyl, lumpySphere, mergeParts, type Part } from './geo';
import type { LocationPalette } from './palette';
import { shade } from './palette';
import type { Terrain } from './terrain';

/**
 * The base.
 *
 * The perimeter is still an abstract circle with hit points — nothing here
 * changes that. What changes is that you can now read its state without the
 * HUD: reinforcing bolts scrap plates onto the stakes and then pours a concrete
 * kerb; damage makes stakes lean and sink; a breach drops one contiguous arc
 * flat, so you can see *where* they came through instead of noticing that every
 * third post is missing.
 */

export interface CompoundParams {
  baseX: number;
  baseZ: number;
  tiles: Uint8Array;
  seed: number;
  palette: LocationPalette;
  terrain: Terrain;
}

export interface Compound {
  group: THREE.Group;
  update(wallLevel: number, wallHp: number, wallMaxHp: number, darkness: number): void;
  dispose(): void;
}

const STAKES = 46;
/**
 * Stakes left out for the gateway, centred on the gate bearing. Wide enough
 * that the built gate frame lands inside the opening instead of clashing with
 * the stakes either side of it.
 */
const GATE_SPAN = 5;

/**
 * Yaw that puts a part's local +X along the palisade and its +Z pointing out
 * of the compound, for a part sitting at `angle` on the ring.
 *
 * Everything on the perimeter needs this. `rotationY(-angle)` — the obvious
 * guess — lays +X along the *radius* instead, which turns rails, plates,
 * sandbags and the gate across the wall rather than along it.
 */
function ringYaw(angle: number): number {
  return Math.PI / 2 - angle;
}

export function buildCompound(params: CompoundParams): Compound {
  const { baseX, baseZ, seed, palette, terrain } = params;
  const radius = CONFIG.base.radiusTiles;
  const pal = palette.build;
  const group = new THREE.Group();
  const yard = terrain.heightAt(baseX, baseZ);
  group.position.set(baseX, yard, baseZ);

  const gateIndex = gateBearing(params, radius);
  const gateSet = new Set<number>();
  for (let k = -Math.floor(GATE_SPAN / 2); k <= Math.floor(GATE_SPAN / 2); k++) {
    gateSet.add((gateIndex + k + STAKES) % STAKES);
  }

  const timber = pal.timber;
  const posts: number[] = [];
  for (let i = 0; i < STAKES; i++) if (!gateSet.has(i)) posts.push(i);

  // ---- palisade -----------------------------------------------------------
  const stakeMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.88,
    metalness: 0,
  });
  const stakeGeo = mergeParts([
    box(0.3, 1, 0.26, timber, 0, 0.5, 0),
    { geo: pointedTop(0.3, 0.26), color: shade(timber, 0.14) },
  ]);
  const stakes = new THREE.InstancedMesh(stakeGeo, stakeMaterial, posts.length);
  stakes.castShadow = true;
  stakes.receiveShadow = true;
  group.add(stakes);

  // Rails tying the stakes into one wall.
  const railMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.9,
    metalness: 0,
  });
  const railStep = (Math.PI * 2) / STAKES;
  const railLen = 2 * radius * Math.sin(railStep / 2) + 0.12;
  const railGeo = mergeParts([box(railLen, 0.14, 0.1, shade(timber, -0.12))]);
  const rails = new THREE.InstancedMesh(railGeo, railMaterial, posts.length * 2);
  rails.castShadow = true;
  group.add(rails);

  // Scrap plating, bolted on from wall level 2.
  const plateGeo = mergeParts([
    box(0.34, 0.52, 0.06, pal.metal, 0, 0, 0),
    box(0.06, 0.06, 0.04, shade(pal.metal, 0.3), -0.11, 0.18, -0.04),
    box(0.06, 0.06, 0.04, shade(pal.metal, 0.3), 0.11, -0.18, -0.04),
  ]);
  const plates = new THREE.InstancedMesh(
    plateGeo,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.5 }),
    posts.length,
  );
  plates.castShadow = true;
  plates.visible = false;
  group.add(plates);

  // Concrete kerb, poured from wall level 4.
  const kerb = new THREE.Mesh(
    new THREE.TorusGeometry(radius, 0.24, 6, 40),
    new THREE.MeshStandardMaterial({ color: pal.stone, roughness: 1, metalness: 0 }),
  );
  kerb.rotation.x = Math.PI / 2;
  kerb.position.y = 0.2;
  kerb.scale.set(1, 1, 0.6);
  kerb.receiveShadow = true;
  kerb.visible = false;
  group.add(kerb);

  // Sandbag berm on the inside face.
  const bagParts: Part[] = [];
  for (let i = 0; i < 3; i++) {
    const geo = lumpySphere(0.2, 700 + i, 0.22);
    geo.scale(1.5, 0.7, 1);
    geo.translate((i - 1) * 0.34, 0.14 + (i === 1 ? 0.16 : 0), 0);
    bagParts.push({ geo, color: shade('#9c8f6d', (i - 1) * 0.08) });
  }
  const bags = new THREE.InstancedMesh(
    mergeParts(bagParts),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 }),
    posts.length,
  );
  bags.castShadow = true;
  bags.receiveShadow = true;
  group.add(bags);

  // ---- gate, tower, braziers ---------------------------------------------
  const fixed: Part[] = [];
  addGate(fixed, gateIndex, radius, pal);
  addTower(fixed, pal);
  const braziers = addBraziers(fixed, radius, pal, seed);

  const fixedMesh = new THREE.Mesh(
    mergeParts(fixed),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.05 }),
  );
  fixedMesh.castShadow = true;
  fixedMesh.receiveShadow = true;
  group.add(fixedMesh);

  // Fire bowls and the strung bulbs glow rather than light; the base beacon in
  // the scene does the actual illuminating.
  const emberMaterial = new THREE.MeshStandardMaterial({
    color: '#ff7a3a',
    emissive: new THREE.Color('#ff7a3a'),
    emissiveIntensity: 0.4,
    roughness: 1,
  });
  const emberGeo = mergeParts([{ geo: lumpySphere(0.22, 55, 0.35), color: '#ffffff' }]);
  const embers = new THREE.InstancedMesh(emberGeo, emberMaterial, braziers.length);
  group.add(embers);

  const bulbMaterial = new THREE.MeshStandardMaterial({
    color: '#ffd9a0',
    emissive: new THREE.Color('#ffd9a0'),
    emissiveIntensity: 0.2,
    roughness: 1,
  });
  const bulbs = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.055, 6, 5),
    bulbMaterial,
    STAKES,
  );
  group.add(bulbs);

  const fireLights: THREE.PointLight[] = braziers.map((b) => {
    const light = new THREE.PointLight('#ff9a52', 0, 7, 2);
    light.position.set(b.x, 1.15, b.z);
    group.add(light);
    return light;
  });

  // ---- placement ----------------------------------------------------------
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const yawQ = new THREE.Quaternion();
  const tiltAxis = new THREE.Vector3();
  const e = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const tint = new THREE.Color();

  braziers.forEach((b, i) => {
    m.compose(pos.set(b.x, 1.05, b.z), q.identity(), scl.set(1, 0.6, 1));
    embers.setMatrixAt(i, m);
  });
  embers.instanceMatrix.needsUpdate = true;

  for (let i = 0; i < STAKES; i++) {
    const angle = (i / STAKES) * Math.PI * 2;
    const sag = Math.sin(i * 1.7) * 0.06;
    m.compose(
      pos.set(Math.cos(angle) * (radius - 0.1), 1.68 + sag, Math.sin(angle) * (radius - 0.1)),
      q.identity(),
      scl.set(1, 1, 1),
    );
    bulbs.setMatrixAt(i, m);
  }
  bulbs.instanceMatrix.needsUpdate = true;

  let lastKey = '';
  const apply = (level: number, hp: number, maxHp: number): void => {
    const pct = maxHp > 0 ? hp / maxHp : 0;
    const breached = hp <= 0;
    const height = 1.75 + level * 0.16;

    // A breach opens one arc, always the same arc for a given run.
    const breachStart = Math.floor(hash01(gateIndex, 3, seed) * STAKES);
    const breachWidth = Math.round(STAKES * 0.16);

    posts.forEach((stakeIndex, i) => {
      const angle = (stakeIndex / STAKES) * Math.PI * 2;
      const wobble = (hash01(stakeIndex, 1, seed) - 0.5) * 0.16;
      const r = radius + wobble * 0.4;
      const h = height * (0.86 + hash01(stakeIndex, 2, seed) * 0.28);

      const inBreach =
        breached && (stakeIndex - breachStart + STAKES) % STAKES < breachWidth;
      // Below half strength, stakes start to lean and sink.
      const strain = Math.max(0, 1 - pct / 0.6);
      const lean = inBreach ? 1.35 : strain * (hash01(stakeIndex, 4, seed) - 0.4) * 0.5;
      const sink = inBreach ? 0.35 : strain * hash01(stakeIndex, 5, seed) * 0.18;

      // Lean is a tilt about the tangent, so a stake always goes over away
      // from the yard however far round the ring it sits.
      tiltAxis.set(Math.sin(angle), 0, -Math.cos(angle));
      q.setFromAxisAngle(tiltAxis, lean).multiply(yawQ.setFromEuler(e.set(0, ringYaw(angle), 0)));
      m.compose(
        pos.set(Math.cos(angle) * r, -sink, Math.sin(angle) * r),
        q,
        scl.set(1, h, 1),
      );
      stakes.setMatrixAt(i, m);

      const v = 0.85 + hash01(stakeIndex, 6, seed) * 0.3;
      tint.setRGB(v, v * 0.98, v * 0.94);
      stakes.setColorAt(i, tint);

      // Plates ride the stake.
      m.compose(
        pos.set(Math.cos(angle) * (r - 0.16), h * 0.55 - sink, Math.sin(angle) * (r - 0.16)),
        q,
        scl.set(1, 1, 1),
      );
      plates.setMatrixAt(i, m);

      // Sandbags stay put even when the stakes go over.
      m.compose(
        pos.set(Math.cos(angle) * (r - 0.42), 0, Math.sin(angle) * (r - 0.42)),
        q.setFromEuler(e.set(0, ringYaw(angle), 0)),
        scl.set(1, 1, 1),
      );
      bags.setMatrixAt(i, m);

      // Two rails per bay, hidden where the wall is down and where the bay is
      // the gateway — otherwise a rail juts out over the opening.
      const overGate = gateSet.has((stakeIndex + 1) % STAKES);
      for (let band = 0; band < 2; band++) {
        const mid = angle + railStep / 2;
        const railY = (0.55 + band * 0.62) * height - sink;
        m.compose(
          pos.set(Math.cos(mid) * r, inBreach || overGate ? -4 : railY, Math.sin(mid) * r),
          q.setFromEuler(e.set(0, ringYaw(mid), 0)),
          scl.set(1, 1, 1),
        );
        rails.setMatrixAt(i * 2 + band, m);
      }
    });

    stakes.instanceMatrix.needsUpdate = true;
    rails.instanceMatrix.needsUpdate = true;
    plates.instanceMatrix.needsUpdate = true;
    bags.instanceMatrix.needsUpdate = true;
    if (stakes.instanceColor) stakes.instanceColor.needsUpdate = true;

    plates.visible = level >= 2;
    kerb.visible = level >= 4;

    // Sound timber, strained timber, ruin.
    const wood = breached ? '#6b4b46' : pct > 0.55 ? '#ffffff' : '#e2c98f';
    stakeMaterial.color.set(wood);
    railMaterial.color.set(wood);
  };

  return {
    group,
    update(wallLevel, wallHp, wallMaxHp, darkness) {
      const key = `${wallLevel}|${Math.round((wallHp / Math.max(1, wallMaxHp)) * 40)}`;
      if (key !== lastKey) {
        lastKey = key;
        apply(wallLevel, wallHp, wallMaxHp);
      }
      emberMaterial.emissiveIntensity = 0.25 + darkness * 2.4;
      bulbMaterial.emissiveIntensity = 0.1 + darkness * 1.0;
      for (const light of fireLights) light.intensity = darkness * 6;
    },
    dispose() {
      group.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        obj.geometry.dispose();
        const mat = obj.material;
        if (Array.isArray(mat)) mat.forEach((mm) => mm.dispose());
        else mat.dispose();
      });
    },
  };
}

/** A stake sharpened at the top: four triangles meeting at a point. */
function pointedTop(w: number, d: number): THREE.BufferGeometry {
  const geo = new THREE.ConeGeometry(Math.SQRT1_2, 0.24, 4);
  geo.rotateY(Math.PI / 4);
  geo.scale(w, 1, d);
  geo.translate(0, 1.11, 0);
  return geo;
}

/** The gate faces whichever road comes closest to the base. */
function gateBearing(params: CompoundParams, radius: number): number {
  const { baseX, baseZ, tiles } = params;
  let best = 0;
  let bestScore = Infinity;
  for (let i = 0; i < STAKES; i++) {
    const angle = (i / STAKES) * Math.PI * 2;
    // Walk outward and see how soon we hit a road.
    for (let d = radius; d < radius + 14; d += 0.5) {
      const tx = Math.floor(baseX + Math.cos(angle) * d);
      const tz = Math.floor(baseZ + Math.sin(angle) * d);
      if (tx < 0 || tz < 0 || tx >= CONFIG.mapW || tz >= CONFIG.mapH) break;
      if (tiles[tz * CONFIG.mapW + tx] === Tile.Road) {
        if (d < bestScore) {
          bestScore = d;
          best = i;
        }
        break;
      }
    }
  }
  return best;
}

function addGate(out: Part[], gateIndex: number, radius: number, pal: LocationPalette['build']): void {
  const angle = (gateIndex / STAKES) * Math.PI * 2;
  const parts: Part[] = [];
  const half = 1.5;

  for (const side of [-1, 1]) {
    parts.push(box(0.36, 3.0, 0.36, shade(pal.timber, -0.15), side * half, 1.5, 0));
  }
  parts.push(box(half * 2 + 0.5, 0.3, 0.32, shade(pal.timber, -0.05), 0, 3.05, 0));
  // Two leaves of bolted scrap, hanging slightly open.
  for (const side of [-1, 1]) {
    const leaf = box(half - 0.12, 2.3, 0.16, pal.metal, 0, 0, 0);
    leaf.geo.rotateY(side * 0.24);
    leaf.geo.translate(side * (half / 2 + 0.1), 1.2, side * 0.16);
    parts.push(leaf);
    const bar = box(half - 0.2, 0.12, 0.06, shade(pal.metal, 0.25), 0, 0, 0);
    bar.geo.rotateZ(side * 0.34);
    bar.geo.rotateY(side * 0.24);
    bar.geo.translate(side * (half / 2 + 0.1), 1.3, side * 0.24);
    parts.push(bar);
  }

  const m = new THREE.Matrix4()
    .makeRotationY(ringYaw(angle))
    .premultiply(
      new THREE.Matrix4().makeTranslation(Math.cos(angle) * radius, 0, Math.sin(angle) * radius),
    );
  for (const p of parts) p.geo.applyMatrix4(m);
  out.push(...parts);
}

function addTower(out: Part[], pal: LocationPalette['build']): void {
  const legH = 3.2;
  const spread = 0.85;
  for (const dx of [-1, 1]) {
    for (const dz of [-1, 1]) {
      const leg = cyl(0.1, 0.14, legH, pal.timber, dx * spread, legH / 2, dz * spread, 6);
      leg.geo.translate(0, 0, 0);
      out.push(leg);
    }
  }
  // Cross-bracing on two faces so it reads as built, not planted.
  for (const dz of [-1, 1]) {
    const brace = box(spread * 2.1, 0.1, 0.08, shade(pal.timber, -0.1));
    brace.geo.rotateZ(0.55);
    brace.geo.translate(0, legH * 0.5, dz * spread);
    out.push(brace);
  }

  out.push(box(2.4, 0.16, 2.4, shade(pal.timber, 0.1), 0, legH + 0.08, 0));
  for (const [dx, dz] of [
    [0, 1],
    [0, -1],
    [1, 0],
    [-1, 0],
  ] as const) {
    out.push(box(dx === 0 ? 2.4 : 0.1, 0.1, dz === 0 ? 2.4 : 0.1, pal.timber, dx * 1.15, legH + 0.85, dz * 1.15));
    out.push(box(dx === 0 ? 2.4 : 0.08, 0.5, dz === 0 ? 2.4 : 0.08, shade(pal.timber, -0.2), dx * 1.15, legH + 0.45, dz * 1.15));
  }
  // A lean-to roof over the platform.
  const roof = box(2.7, 0.12, 2.7, pal.roof[0]!, 0, 0, 0);
  roof.geo.rotateX(0.18);
  roof.geo.translate(0, legH + 1.75, 0);
  out.push(roof);
  for (const dx of [-1, 1]) {
    out.push(box(0.09, 0.95, 0.09, pal.timber, dx * 1.05, legH + 1.25, -1.05));
  }
}

function addBraziers(
  out: Part[],
  radius: number,
  pal: LocationPalette['build'],
  seed: number,
): { x: number; z: number }[] {
  const spots: { x: number; z: number }[] = [];
  for (let i = 0; i < 3; i++) {
    const angle = ((i + 0.5) / 3) * Math.PI * 2 + hash01(i, 9, seed) * 0.5;
    const r = radius * 0.62;
    const x = Math.cos(angle) * r;
    const z = Math.sin(angle) * r;
    spots.push({ x, z });
    out.push(cyl(0.34, 0.24, 0.36, pal.metal, x, 0.98, z, 8));
    for (let leg = 0; leg < 3; leg++) {
      const a = (leg / 3) * Math.PI * 2;
      const post = cyl(0.05, 0.05, 0.9, shade(pal.metal, -0.2), 0, 0, 0, 5);
      post.geo.rotateZ(Math.cos(a) * 0.16);
      post.geo.rotateX(Math.sin(a) * 0.16);
      post.geo.translate(x + Math.cos(a) * 0.2, 0.45, z + Math.sin(a) * 0.2);
      out.push(post);
    }
  }
  return spots;
}
