import * as THREE from 'three';
import type { Appearance } from './appearance';
import {
  animateAvatar,
  buildAvatar,
  limb,
  type Avatar,
  type AvatarAnimation,
} from './avatar';
import { box as geoBox, mergeParts, type Part } from './geo';

export interface ThreatAnimation extends AvatarAnimation {
  /** 0..1 charge-up before the discrete impact event. */
  anticipationProgress: number | null;
}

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

function attackAmount(progress: number | null): number {
  if (progress === null) return 0;
  const t = Math.max(0, Math.min(1, progress));
  return Math.pow(1 - t, 2);
}

function anticipationAmount(progress: number | null): number {
  if (progress === null) return 0;
  const t = Math.max(0, Math.min(1, progress));
  return t * t * (3 - 2 * t);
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
  mouth.position.set(0, 1.43, 0.18);
  avatar.body.add(mouth);
  // Hunched, arms out in front.
  const setHurt = tintable(avatar.root);
  return {
    root: avatar.root,
    strideScale: avatar.strideScale,
    update(animation) {
      animateAvatar(avatar, {
        ...animation,
        walkPhase: animation.walkPhase * 0.7,
      });
      const bite = attackAmount(animation.attackProgress);
      const anticipation = anticipationAmount(animation.anticipationProgress);
      avatar.body.rotation.x += 0.14 - anticipation * 0.18 + bite * 0.32;
      avatar.body.position.z += bite * 0.24 - anticipation * 0.08;
      avatar.armL.rotation.x -= 1.2 - anticipation * 0.72 + bite * 0.3;
      avatar.armR.rotation.x -= 1.2 - anticipation * 0.72 + bite * 0.3;
      avatar.armL.rotation.z = bite * 0.22;
      avatar.armR.rotation.z = -bite * 0.22;
      mouth.scale.y = 0.38 + bite * 1.15;
    },
    setHurt,
  };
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
      const anticipation = anticipationAmount(animation.anticipationProgress);
      const moveWeight = Math.max(0, Math.min(1, animation.moveWeight));
      spikes.rotation.y = animation.motionTime * 0.8;
      pivot.position.y =
        Math.abs(Math.sin(animation.walkPhase * 1.4)) * 0.1 * moveWeight +
        Math.sin(animation.idleTime * 2.2) * 0.025 * (1 - moveWeight) +
        spit * 0.04;
      pivot.position.z = -animation.hurtAmount * 0.16 - anticipation * 0.08;
      pivot.rotation.z = animation.hurtAmount * 0.12;
      pivot.scale.set(
        1 + spit * 0.18 + anticipation * 0.08,
        1 - spit * 0.2 - anticipation * 0.22,
        1 + spit * 0.3 + anticipation * 0.16,
      );
      goo.visible = animation.attackProgress !== null && animation.attackProgress < 0.74;
      goo.position.z = 0.24 + (animation.attackProgress ?? 0) * 0.58;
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

  const legs = new THREE.Group();
  for (const x of [-0.16, 0.16]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.5, 0.16), dark);
    leg.position.set(x, 0.25, 0);
    legs.add(leg);
  }
  pivot.add(legs);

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
      const anticipation = anticipationAmount(animation.anticipationProgress);
      legs.children.forEach((leg, i) => {
        leg.position.y =
          0.25 + Math.sin(animation.walkPhase + i * Math.PI) * 0.05 * animation.moveWeight;
      });
      pivot.position.set(0, 0, -animation.hurtAmount * 0.16);
      pivot.rotation.set(0, 0, animation.hurtAmount * 0.1);
      head.rotation.y = Math.sin(animation.motionTime * 0.8) * 0.22;
      arms.forEach((arm, i) => {
        arm.rotation.x = anticipation * 0.65 - discharge * 1.25;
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
      zap.visible = animation.attackProgress !== null && animation.attackProgress < 0.7;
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
