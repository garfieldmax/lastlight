import * as THREE from 'three';
import type { Appearance } from './appearance';
import {
  animateAvatar,
  buildAvatar,
  limb,
  type Avatar,
  type AvatarAnimation,
} from './avatar';
import { IMPACT_T } from './clips';
import { box as geoBox, mergeParts, type Part } from './geo';

/**
 * The three threat bodies. The zombie is an avatar with a mouth bolted on, so it
 * inherits the skinned rig; the parasite and robot are hand-built groups of
 * meshes and still tint through `tintable`.
 *
 * `ANIMATION.md` in the repo root is the design doc for how these are built and
 * posed. Verify changes with `npm run poses`.
 */

/**
 * Threats pose from the same struct as everyone else. There is no separate
 * anticipation channel any more: `attackProgress` runs 0..1 across the whole
 * swing with contact at `IMPACT_T`, so the wind-up is simply the part before it.
 */
export type ThreatAnimation = AvatarAnimation;

export interface ThreatModel {
  root: THREE.Group;
  strideScale: number;
  update(animation: ThreatAnimation): void;
  setHurt(hurt: boolean): void;
}

const ZOMBIE_LOOK: Appearance = {
  kind: 'human',
  name: 'zombie',
  skin: '#7fa05a',
  hair: 'short',
  hairColor: '#2b3320',
  eyes: '#d8e88a',
  shirt: '#4d4a3c',
  pants: '#3a3830',
  shoes: '#2a251d',
  pattern: 'solid',
  wings: 'bat',
  wingColor: '#2b3320',
  accessory: 'none',
  accessoryColor: '#000000',
  height: 1.02,
  build: 1.05,
};

export function buildThreatModel(kindId: string, color: string): ThreatModel {
  if (kindId === 'parasite') return buildParasite(color);
  if (kindId === 'robot') return buildRobot(color);
  return buildZombie(color);
}

/**
 * Whitens a model that is built from per-part Lambert materials. Only the
 * parasite and the robot are: an avatar keeps its colours in vertex attributes,
 * where whitening `material.color` would multiply against them and do nothing,
 * so those use `Avatar.setTint` instead.
 */
function tintable(root: THREE.Object3D): (hurt: boolean) => void {
  const originals: { mat: THREE.MeshLambertMaterial; color: number }[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshLambertMaterial) {
      originals.push({ mat: obj.material, color: obj.material.color.getHex() });
    }
  });
  let current = false;
  return (hurt: boolean) => {
    if (hurt === current) return;
    current = hurt;
    for (const o of originals) o.mat.color.setHex(hurt ? 0xffffff : o.color);
  };
}

/** 1 at contact, decaying away through the follow-through. Zero before it. */
function attackAmount(progress: number | null | undefined): number {
  if (progress === null || progress === undefined) return 0;
  const t = Math.max(0, Math.min(1, progress));
  if (t < IMPACT_T) return 0;
  const u = (t - IMPACT_T) / (1 - IMPACT_T);
  return (1 - u) * (1 - u);
}

/** Rises to 1 across the wind-up, then hands over to `attackAmount`. */
function anticipationAmount(progress: number | null | undefined): number {
  if (progress === null || progress === undefined) return 0;
  const t = Math.max(0, Math.min(1, progress));
  if (t >= IMPACT_T) return 0;
  const u = t / IMPACT_T;
  return u * u * (3 - 2 * u);
}

/** Whether a projectile or discharge effect should be on screen. */
function effectLive(progress: number | null | undefined, tail: number): boolean {
  if (progress === null || progress === undefined) return false;
  return progress >= IMPACT_T && progress < IMPACT_T + tail;
}

function placedPart(
  geo: THREE.BufferGeometry,
  color: string,
  position = new THREE.Vector3(),
  rotation = new THREE.Euler(),
): Part {
  geo.applyMatrix4(
    new THREE.Matrix4().compose(
      position,
      new THREE.Quaternion().setFromEuler(rotation),
      new THREE.Vector3(1, 1, 1),
    ),
  );
  return { geo, color };
}

function buildZombie(color: string): ThreatModel {
  const avatar: Avatar = buildAvatar({ ...ZOMBIE_LOOK, skin: color });
  if (avatar.heldItem) avatar.heldItem.visible = false;
  const mouthParts: Part[] = [geoBox(0.2, 0.09, 0.035, '#241a17')];
  for (const x of [-0.065, 0, 0.065]) {
    mouthParts.push(placedPart(
      new THREE.ConeGeometry(0.018, 0.07, 4),
      '#ddd5ad',
      new THREE.Vector3(x, -0.065, 0.025),
      new THREE.Euler(0, 0, Math.PI),
    ));
  }
  const mouth = new THREE.Mesh(
    mergeParts(mouthParts),
    new THREE.MeshBasicMaterial({ vertexColors: true }),
  );
  // This object is head-local: the head bone already sits at y=1.34.
  mouth.position.set(0, 0.09, 0.18);
  // The jaw rides the head, so a lunge carries it.
  avatar.bones.head.add(mouth);
  // The hunch, the shamble and the lunging bite are all clip data now; nothing
  // is bolted on after the fact, which is why this body can be hurt mid-bite
  // and get both.
  avatar.clipSet = 'zombie';
  const setHurt = (hurt: boolean): void => avatar.setTint(hurt ? 1 : 0);
  return {
    root: avatar.root,
    strideScale: avatar.strideScale,
    update(animation) {
      animateAvatar(avatar, {
        ...animation,
        walkPhase: animation.walkPhase * 0.7,
      });
      mouth.scale.y = 0.38 + biteOpening(animation.attackProgress) * 1.15;
    },
    setHurt,
  };
}

/** The jaw gapes through the lunge and snaps shut just after contact. */
function biteOpening(progress: number | null): number {
  if (progress === null) return 0;
  const t = Math.max(0, Math.min(1, progress));
  if (t < IMPACT_T) return Math.min(1, t / IMPACT_T);
  return Math.max(0, 1 - (t - IMPACT_T) / 0.3);
}

function buildParasite(color: string): ThreatModel {
  const root = new THREE.Group();
  // Everything hangs off a pivot: `root.position.y` belongs to the scene now,
  // which sets it from the terrain height under the threat.
  const pivot = new THREE.Group();
  root.add(pivot);
  const skin = new THREE.MeshLambertMaterial({ color });
  const bodyMesh = new THREE.Mesh(new THREE.SphereGeometry(0.34, 10, 8), skin);
  bodyMesh.scale.set(1.2, 0.7, 1.2);
  bodyMesh.position.y = 0.28;
  pivot.add(bodyMesh);

  const spikes = new THREE.Group();
  for (let i = 0; i < 6; i++) {
    const spike = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.28, 5), skin);
    const angle = (i / 6) * Math.PI * 2;
    spike.position.set(Math.cos(angle) * 0.24, 0.42, Math.sin(angle) * 0.24);
    spike.rotation.z = Math.cos(angle) * -0.5;
    spike.rotation.x = Math.sin(angle) * 0.5;
    spikes.add(spike);
  }
  pivot.add(spikes);

  const eye = new THREE.Mesh(
    new THREE.SphereGeometry(0.09, 8, 6),
    new THREE.MeshBasicMaterial({ color: '#ffe17a' }),
  );
  eye.position.set(0, 0.34, 0.3);
  pivot.add(eye);

  // Three paired feet turn a generic hovering blob into a scuttling hunter.
  // They remain separate because each pair needs an independent gait phase.
  const legs: { root: THREE.Group; side: number; phase: number }[] = [];
  for (const side of [-1, 1]) {
    for (let row = 0; row < 3; row++) {
      const leg = limb(0.065, 0.34, 0.075, skin, {
        x: side * 0.22,
        y: 0.27,
        z: 0.2 - row * 0.2,
      });
      leg.rotation.z = side * 1.02;
      pivot.add(leg);
      legs.push({
        root: leg,
        side,
        phase: row * Math.PI * 0.72 + (side < 0 ? Math.PI : 0),
      });
    }
  }

  const gooParts: Part[] = [
    placedPart(
      new THREE.CylinderGeometry(0.035, 0.075, 0.5, 6),
      '#b9ff72',
      new THREE.Vector3(0, 0, 0.22),
      new THREE.Euler(Math.PI / 2, 0, 0),
    ),
  ];
  for (const [x, y, z, size] of [
    [0, 0, 0.48, 0.13],
    [-0.09, 0.05, 0.64, 0.075],
    [0.1, -0.04, 0.74, 0.055],
  ] as const) {
    gooParts.push(placedPart(
      new THREE.SphereGeometry(size, 7, 5),
      '#b9ff72',
      new THREE.Vector3(x, y, z),
    ));
  }
  const goo = new THREE.Mesh(
    mergeParts(gooParts),
    new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    }),
  );
  goo.position.set(0, 0.32, 0.24);
  goo.visible = false;
  pivot.add(goo);

  const setHurt = tintable(root);
  return {
    root,
    strideScale: 0.55,
    update(animation) {
      const spit = attackAmount(animation.attackProgress);
      const anticipation = anticipationAmount(animation.attackProgress);
      const moveWeight = Math.max(0, Math.min(1, animation.moveWeight));
      const stride = Math.sin(animation.walkPhase);
      const hop = Math.max(0, Math.sin(animation.walkPhase * 2));
      spikes.rotation.y = animation.motionTime * 0.8;
      pivot.position.y =
        hop * 0.085 * moveWeight +
        Math.sin(animation.idleTime * 2.2) * 0.025 * (1 - moveWeight) +
        spit * 0.04;
      pivot.position.z = -animation.hurtAmount * 0.16 - anticipation * 0.08;
      pivot.rotation.x = moveWeight * 0.1 - anticipation * 0.16;
      pivot.rotation.z =
        stride * 0.07 * moveWeight + animation.hurtAmount * 0.12;
      pivot.scale.set(
        1 + spit * 0.18 + anticipation * 0.08 + (1 - hop) * 0.04 * moveWeight,
        1 - spit * 0.2 - anticipation * 0.22 - (1 - hop) * 0.07 * moveWeight,
        1 + spit * 0.3 + anticipation * 0.16,
      );
      for (const leg of legs) {
        const step = Math.sin(animation.walkPhase * 2 + leg.phase);
        leg.root.rotation.x = step * 0.48 * moveWeight;
        leg.root.rotation.z =
          leg.side * (1.02 + Math.max(0, -step) * 0.18 * moveWeight);
      }
      goo.visible = effectLive(animation.attackProgress, 0.5);
      goo.position.z = 0.24 + Math.max(0, (animation.attackProgress ?? 0) - IMPACT_T) * 0.9;
      goo.scale.setScalar(0.65 + spit * 0.7);
    },
    setHurt,
  };
}

function buildRobot(color: string): ThreatModel {
  const root = new THREE.Group();
  const pivot = new THREE.Group();
  root.add(pivot);
  const shell = new THREE.MeshLambertMaterial({ color });
  const dark = new THREE.MeshLambertMaterial({ color: '#3a4148' });

  const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.6, 0.4), shell);
  chassis.position.y = 0.8;
  pivot.add(chassis);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.24, 0.28), shell);
  head.position.y = 1.24;
  pivot.add(head);

  const eye = new THREE.Mesh(
    new THREE.BoxGeometry(0.18, 0.05, 0.02),
    new THREE.MeshBasicMaterial({ color: '#ff5a5a' }),
  );
  eye.position.set(0, 1.26, 0.15);
  pivot.add(eye);
  const eyeMaterial = eye.material as THREE.MeshBasicMaterial;

  const legs: THREE.Group[] = [];
  for (const x of [-0.16, 0.16]) {
    const leg = limb(0.14, 0.48, 0.16, dark, { x, y: 0.52, z: 0 });
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, 0.28), dark);
    foot.position.set(0, -0.48, 0.07);
    foot.castShadow = true;
    leg.add(foot);
    legs.push(leg);
    pivot.add(leg);
  }

  const arms: THREE.Group[] = [];
  for (const x of [-0.33, 0.33]) {
    const arm = limb(0.12, 0.44, 0.14, dark, { x, y: 1.07, z: 0.06 });
    arms.push(arm);
    pivot.add(arm);
  }

  const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.22, 5), dark);
  antenna.position.set(0.1, 1.46, 0);
  pivot.add(antenna);

  const zapParts: Part[] = [placedPart(new THREE.OctahedronGeometry(0.1), '#79e8ff')];
  for (let i = 0; i < 4; i++) {
    zapParts.push(placedPart(
      new THREE.BoxGeometry(0.045, 0.045, 0.28),
      '#79e8ff',
      new THREE.Vector3(
        (i % 2 === 0 ? -1 : 1) * 0.06,
        (i % 3 - 1) * 0.035,
        0.16 + i * 0.22,
      ),
      new THREE.Euler(0, (i % 2 === 0 ? -1 : 1) * 0.42, 0),
    ));
  }
  const zap = new THREE.Mesh(
    mergeParts(zapParts),
    new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  zap.position.set(0, 0.92, 0.28);
  zap.visible = false;
  pivot.add(zap);

  const setHurt = tintable(root);
  return {
    root,
    strideScale: 0.9,
    update(animation) {
      const discharge = attackAmount(animation.attackProgress);
      const anticipation = anticipationAmount(animation.attackProgress);
      const moveWeight = Math.max(0, Math.min(1, animation.moveWeight));
      const stride = Math.sin(animation.walkPhase);
      const actionWeight = Math.max(discharge, anticipation);
      legs.forEach((leg, i) => {
        leg.rotation.x = stride * (i === 0 ? 0.58 : -0.58) * moveWeight;
      });
      pivot.position.set(
        0,
        Math.abs(Math.cos(animation.walkPhase)) * 0.035 * moveWeight,
        -animation.hurtAmount * 0.16,
      );
      pivot.rotation.set(
        moveWeight * 0.055,
        0,
        stride * 0.035 * moveWeight + animation.hurtAmount * 0.1,
      );
      chassis.rotation.y = -stride * 0.11 * moveWeight;
      head.rotation.y =
        Math.sin(animation.motionTime * 0.8) * 0.22 * (1 - moveWeight) +
        stride * 0.14 * moveWeight;
      arms.forEach((arm, i) => {
        const armStride = stride * (i === 0 ? -0.38 : 0.38) * moveWeight;
        arm.rotation.x =
          armStride * (1 - actionWeight) + anticipation * 0.65 - discharge * 1.25;
        arm.rotation.z = (i === 0 ? -1 : 1) * (discharge * 0.24 + anticipation * 0.12);
        arm.position.z = 0.06 + discharge * 0.12 - anticipation * 0.05;
      });
      antenna.rotation.z =
        Math.sin(animation.motionTime * 3.5) * 0.08 +
        discharge * 0.2 +
        anticipation * 0.16;
      eye.scale.x = 1 + discharge * 0.75 + anticipation * 0.3;
      eyeMaterial.color.set(
        discharge > 0.15 ? '#d9fbff' : anticipation > 0.15 ? '#ffbf5a' : '#ff5a5a',
      );
      zap.visible = effectLive(animation.attackProgress, 0.44);
      zap.scale.set(0.65 + discharge * 0.6, 0.65 + discharge * 0.6, 0.35 + discharge);
    },
    setHurt,
  };
}

export function disposeThreatModel(model: ThreatModel): void {
  model.root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.geometry.dispose();
    const material = obj.material;
    if (Array.isArray(material)) material.forEach((m) => m.dispose());
    else material.dispose();
  });
}
