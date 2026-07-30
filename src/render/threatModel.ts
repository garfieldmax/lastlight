import * as THREE from 'three';
import type { Appearance } from './appearance';
import { animateAvatar, buildAvatar, type Avatar } from './avatar';

export interface ThreatModel {
  root: THREE.Group;
  update(phase: number, moving: boolean): void;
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

function buildZombie(color: string): ThreatModel {
  const avatar: Avatar = buildAvatar({ ...ZOMBIE_LOOK, skin: color });
  // Hunched, arms out in front.
  avatar.body.rotation.x = 0.14;
  const setHurt = tintable(avatar.root);
  return {
    root: avatar.root,
    update(phase, moving) {
      animateAvatar(avatar, phase * 0.7, moving);
      avatar.armL.rotation.x -= 1.2;
      avatar.armR.rotation.x -= 1.2;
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

  const setHurt = tintable(root);
  return {
    root,
    update(phase, moving) {
      spikes.rotation.y = phase * 0.5;
      pivot.position.y = moving ? Math.abs(Math.sin(phase * 1.4)) * 0.1 : 0;
    },
    setHurt,
  };
}

function buildRobot(color: string): ThreatModel {
  const root = new THREE.Group();
  const shell = new THREE.MeshLambertMaterial({ color });
  const dark = new THREE.MeshLambertMaterial({ color: '#3a4148' });

  const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.6, 0.4), shell);
  chassis.position.y = 0.8;
  root.add(chassis);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.24, 0.28), shell);
  head.position.y = 1.24;
  root.add(head);

  const eye = new THREE.Mesh(
    new THREE.BoxGeometry(0.18, 0.05, 0.02),
    new THREE.MeshBasicMaterial({ color: '#ff5a5a' }),
  );
  eye.position.set(0, 1.26, 0.15);
  root.add(eye);

  const legs = new THREE.Group();
  for (const x of [-0.16, 0.16]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.5, 0.16), dark);
    leg.position.set(x, 0.25, 0);
    legs.add(leg);
  }
  root.add(legs);

  for (const x of [-0.33, 0.33]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.44, 0.14), dark);
    arm.position.set(x, 0.85, 0.06);
    root.add(arm);
  }

  const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.22, 5), dark);
  antenna.position.set(0.1, 1.46, 0);
  root.add(antenna);

  const setHurt = tintable(root);
  return {
    root,
    update(phase, moving) {
      legs.children.forEach((leg, i) => {
        leg.position.y = 0.25 + (moving ? Math.sin(phase + i * Math.PI) * 0.05 : 0);
      });
      head.rotation.y = Math.sin(phase * 0.3) * 0.3;
    },
    setHurt,
  };
}
