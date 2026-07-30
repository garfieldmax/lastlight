import * as THREE from 'three';
import type { Appearance } from './appearance';

/**
 * Everything is boxes. One model builder is shared by the character creator
 * preview and the in-world characters, so what you make is what you play.
 * Units are tiles: a default adult is ~1.7 tall.
 */
export interface Avatar {
  root: THREE.Group;
  /** Hip/shoulder pivots, swung by `animateAvatar`. */
  legL: THREE.Group;
  legR: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  body: THREE.Group;
}

function mat(color: string): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color });
}

function box(
  w: number,
  h: number,
  d: number,
  material: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  return mesh;
}

/** A limb that rotates about its top end. */
function limb(w: number, h: number, d: number, material: THREE.Material, pivotY: number, x: number): THREE.Group {
  const g = new THREE.Group();
  g.position.set(x, pivotY, 0);
  g.add(box(w, h, d, material, 0, -h / 2, 0));
  return g;
}

export function buildAvatar(a: Appearance): Avatar {
  const skin = mat(a.skin);
  const shirt = mat(a.shirt);
  const pants = mat(a.pants);
  const shoes = mat(a.shoes);
  const hairMat = mat(a.hairColor);
  const eyeMat = mat(a.eyes);
  const accMat = mat(a.accessoryColor);

  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const legL = limb(0.17, 0.62, 0.19, pants, 0.7, -0.13);
  const legR = limb(0.17, 0.62, 0.19, pants, 0.7, 0.13);
  legL.add(box(0.19, 0.1, 0.26, shoes, 0, -0.65, 0.03));
  legR.add(box(0.19, 0.1, 0.26, shoes, 0, -0.65, 0.03));
  body.add(legL, legR);

  body.add(box(0.46, 0.55, 0.27, shirt, 0, 0.98, 0));

  const armL = limb(0.14, 0.52, 0.16, shirt, 1.2, -0.3);
  const armR = limb(0.14, 0.52, 0.16, shirt, 1.2, 0.3);
  armL.add(box(0.15, 0.13, 0.17, skin, 0, -0.56, 0));
  armR.add(box(0.15, 0.13, 0.17, skin, 0, -0.56, 0));
  body.add(armL, armR);

  body.add(box(0.14, 0.1, 0.18, skin, 0, 1.29, 0)); // neck
  const headY = 1.52;
  body.add(box(0.34, 0.34, 0.32, skin, 0, headY, 0));

  // Eyes on the +Z face; the model faces +Z.
  body.add(box(0.06, 0.06, 0.02, eyeMat, -0.08, headY + 0.03, 0.165));
  body.add(box(0.06, 0.06, 0.02, eyeMat, 0.08, headY + 0.03, 0.165));

  addHair(body, a, hairMat, headY);
  addAccessory(body, a, accMat, headY);

  root.scale.set(a.build, a.height, a.build);
  return { root, legL, legR, armL, armR, body };
}

function addHair(body: THREE.Group, a: Appearance, hair: THREE.Material, headY: number): void {
  const top = headY + 0.18;
  switch (a.hair) {
    case 'bald':
      break;
    case 'short':
      body.add(box(0.36, 0.09, 0.34, hair, 0, top, 0));
      body.add(box(0.36, 0.1, 0.06, hair, 0, top - 0.09, -0.15));
      break;
    case 'long':
      body.add(box(0.36, 0.09, 0.34, hair, 0, top, 0));
      body.add(box(0.34, 0.45, 0.1, hair, 0, headY - 0.06, -0.18));
      break;
    case 'ponytail':
      body.add(box(0.36, 0.09, 0.34, hair, 0, top, 0));
      body.add(box(0.14, 0.34, 0.14, hair, 0, headY - 0.02, -0.22));
      break;
    case 'bun':
      body.add(box(0.36, 0.09, 0.34, hair, 0, top, 0));
      body.add(box(0.2, 0.18, 0.18, hair, 0, top + 0.11, -0.06));
      break;
    case 'curly': {
      for (const [x, z] of [
        [-0.12, 0.1], [0.12, 0.1], [-0.12, -0.1], [0.12, -0.1], [0, 0],
      ] as const) {
        const puff = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 6), hair);
        puff.position.set(x, top + 0.03, z);
        body.add(puff);
      }
      break;
    }
    case 'mohawk':
      body.add(box(0.1, 0.22, 0.34, hair, 0, top + 0.08, 0));
      break;
  }
}

function addAccessory(body: THREE.Group, a: Appearance, acc: THREE.Material, headY: number): void {
  switch (a.accessory) {
    case 'none':
      break;
    case 'cap':
      body.add(box(0.38, 0.12, 0.36, acc, 0, headY + 0.23, 0));
      body.add(box(0.36, 0.04, 0.18, acc, 0, headY + 0.17, 0.24));
      break;
    case 'glasses':
      body.add(box(0.11, 0.09, 0.02, acc, -0.08, headY + 0.03, 0.18));
      body.add(box(0.11, 0.09, 0.02, acc, 0.08, headY + 0.03, 0.18));
      body.add(box(0.06, 0.02, 0.02, acc, 0, headY + 0.03, 0.18));
      break;
    case 'headband':
      body.add(box(0.36, 0.07, 0.34, acc, 0, headY + 0.13, 0));
      break;
    case 'backpack':
      body.add(box(0.32, 0.36, 0.16, acc, 0, 1.02, -0.21));
      break;
    case 'scarf':
      body.add(box(0.38, 0.1, 0.3, acc, 0, 1.27, 0));
      body.add(box(0.12, 0.28, 0.06, acc, 0.08, 1.12, 0.16));
      break;
  }
}

/** `phase` advances while moving; 0 leaves the avatar standing still. */
export function animateAvatar(avatar: Avatar, phase: number, moving: boolean): void {
  const swing = moving ? Math.sin(phase) * 0.7 : 0;
  avatar.legL.rotation.x = swing;
  avatar.legR.rotation.x = -swing;
  avatar.armL.rotation.x = -swing * 0.8;
  avatar.armR.rotation.x = swing * 0.8;
  avatar.body.position.y = moving ? Math.abs(Math.sin(phase)) * 0.04 : 0;
}

export function disposeAvatar(avatar: Avatar): void {
  avatar.root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      const m = obj.material;
      if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
      else m.dispose();
    }
  });
}
