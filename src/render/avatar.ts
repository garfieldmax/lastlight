import * as THREE from 'three';
import type { Appearance, Pattern, WingStyle } from './appearance';
import { mergeParts, type Part } from './geo';

/**
 * Everything is boxes. One model builder is shared by the character creator
 * preview and the in-world characters, so what you make is what you play.
 * Units are tiles: a default adult is ~1.7 tall. Models face +Z.
 */
export interface Avatar {
  root: THREE.Group;
  kind: Appearance['kind'];
  /** Relative stride length. Taller/larger bodies take fewer steps per pixel. */
  strideScale: number;
  /** Limb pivots, swung by `animateAvatar`. On four-legged bodies the "arms" are the front legs. */
  legL: THREE.Group;
  legR: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  body: THREE.Group;
  wingL: THREE.Group | null;
  wingR: THREE.Group | null;
  /** Height the body floats at. Non-zero for the flyers. */
  hover: number;
  /** Species-specific transient effect: claws, spell burst or flame breath. */
  attackFx: THREE.Object3D | null;
  /** Typed handle for the weapon/tool supplied by the shared avatar builder. */
  heldItem: THREE.Object3D | null;
}

const HOVER: Record<string, number> = { cat: 0.3, fairy: 0.5 };
const STRIDE_SCALE: Record<Appearance['kind'], number> = {
  human: 1,
  cat: 0.62,
  fairy: 0.72,
  dragon: 0.9,
};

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

function cone(r: number, h: number, material: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.ConeGeometry(r, h, 5), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  return mesh;
}

/** A limb that rotates about its top end. */
export function limb(
  w: number,
  h: number,
  d: number,
  material: THREE.Material,
  pivot: { x: number; y: number; z?: number },
): THREE.Group {
  const g = new THREE.Group();
  g.position.set(pivot.x, pivot.y, pivot.z ?? 0);
  g.add(box(w, h, d, material, 0, -h / 2, 0));
  return g;
}

export function buildAvatar(a: Appearance): Avatar {
  const avatar =
    a.kind === 'cat'
      ? buildCat(a)
      : a.kind === 'fairy'
        ? buildFairy(a)
        : a.kind === 'dragon'
          ? buildDragon(a)
          : buildHuman(a);

  avatar.hover = HOVER[a.kind] ?? 0;
  avatar.strideScale = STRIDE_SCALE[a.kind] * a.height;
  avatar.body.position.y = avatar.hover;
  avatar.root.scale.set(a.build, a.height, a.build);
  return avatar;
}

// -------------------------------------------------------------------- people

function buildHuman(a: Appearance): Avatar {
  const skin = mat(a.skin);
  const shirt = mat(a.shirt);
  const pants = mat(a.pants);
  const shoes = mat(a.shoes);
  const wood = mat('#765035');

  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const legL = limb(0.17, 0.62, 0.19, pants, { x: -0.13, y: 0.7 });
  const legR = limb(0.17, 0.62, 0.19, pants, { x: 0.13, y: 0.7 });
  legL.add(box(0.19, 0.1, 0.26, shoes, 0, -0.65, 0.03));
  legR.add(box(0.19, 0.1, 0.26, shoes, 0, -0.65, 0.03));
  body.add(legL, legR);

  body.add(box(0.46, 0.55, 0.27, shirt, 0, 0.98, 0));

  const armL = limb(0.14, 0.52, 0.16, shirt, { x: -0.3, y: 1.2 });
  const armR = limb(0.14, 0.52, 0.16, shirt, { x: 0.3, y: 1.2 });
  armL.add(box(0.15, 0.13, 0.17, skin, 0, -0.56, 0));
  armR.add(box(0.15, 0.13, 0.17, skin, 0, -0.56, 0));
  // Held items deliberately live in the shared builder: the creator preview
  // advertises the same combat silhouette the player gets in-world.
  const stick = box(0.075, 0.82, 0.075, wood, 0, -0.88, 0.03);
  armR.add(stick);
  body.add(armL, armR);

  body.add(box(0.14, 0.1, 0.18, skin, 0, 1.29, 0)); // neck
  const headY = 1.52;
  body.add(box(0.34, 0.34, 0.32, skin, 0, headY, 0));
  addEyes(body, a, headY, 0.165, 0.08);
  addHair(body, a, headY);
  addAccessory(body, a, headY, 1.02);

  return {
    root,
    kind: 'human',
    strideScale: 1,
    body,
    legL,
    legR,
    armL,
    armR,
    wingL: null,
    wingR: null,
    hover: 0,
    attackFx: null,
    heldItem: stick,
  };
}

// --------------------------------------------------------------------- fairy

function buildFairy(a: Appearance): Avatar {
  const skin = mat(a.skin);
  const dress = mat(a.shirt);
  const shoes = mat(a.shoes);
  const wandWood = mat('#77543c');

  const root = new THREE.Group();
  const body = new THREE.Group();
  body.scale.setScalar(0.74);
  root.add(body);

  const legL = limb(0.12, 0.5, 0.13, skin, { x: -0.1, y: 0.62 });
  const legR = limb(0.12, 0.5, 0.13, skin, { x: 0.1, y: 0.62 });
  legL.add(box(0.14, 0.08, 0.2, shoes, 0, -0.53, 0.02));
  legR.add(box(0.14, 0.08, 0.2, shoes, 0, -0.53, 0.02));
  body.add(legL, legR);

  // Bodice plus a flared skirt.
  body.add(box(0.34, 0.4, 0.22, dress, 0, 0.86, 0));
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.36, 0.34, 10), dress);
  skirt.position.y = 0.63;
  skirt.castShadow = true;
  body.add(skirt);

  const armL = limb(0.1, 0.44, 0.11, skin, { x: -0.22, y: 1.02 });
  const armR = limb(0.1, 0.44, 0.11, skin, { x: 0.22, y: 1.02 });
  const wand = new THREE.Group();
  wand.add(box(0.035, 0.52, 0.035, wandWood, 0, -0.6, 0));
  const wandTip = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.075),
    new THREE.MeshBasicMaterial({ color: lighten(a.wingColor, 0.45) }),
  );
  wandTip.position.y = -0.88;
  wand.add(wandTip);
  armR.add(wand);
  body.add(armL, armR);

  const headY = 1.32;
  body.add(box(0.12, 0.09, 0.14, skin, 0, 1.13, 0));
  body.add(box(0.32, 0.32, 0.3, skin, 0, headY, 0));
  addEyes(body, a, headY, 0.155, 0.075);
  addHair(body, a, headY);
  addAccessory(body, a, headY, 0.9);

  const { left, right } = buildWings(a.wings, a.wingColor, 0.9);
  left.position.set(-0.07, 1.0, -0.14);
  right.position.set(0.07, 1.0, -0.14);
  body.add(left, right);

  const attackFx = buildSpellFx(lighten(a.wingColor, 0.45));
  body.add(attackFx);

  return {
    root,
    kind: 'fairy',
    strideScale: 1,
    body,
    legL,
    legR,
    armL,
    armR,
    wingL: left,
    wingR: right,
    hover: 0,
    attackFx,
    heldItem: wand,
  };
}

// ----------------------------------------------------------------------- cat

function buildCat(a: Appearance): Avatar {
  const fur = mat(a.skin);
  const marks = mat(a.hairColor);
  const collar = mat(a.shirt);

  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  body.add(box(0.34, 0.3, 0.62, fur, 0, 0.5, -0.02));

  // Front legs stand in for arms so the shared walk cycle gives a diagonal gait.
  const armL = limb(0.11, 0.36, 0.12, fur, { x: -0.12, y: 0.4, z: 0.2 });
  const armR = limb(0.11, 0.36, 0.12, fur, { x: 0.12, y: 0.4, z: 0.2 });
  const legL = limb(0.12, 0.36, 0.13, fur, { x: -0.12, y: 0.4, z: -0.22 });
  const legR = limb(0.12, 0.36, 0.13, fur, { x: 0.12, y: 0.4, z: -0.22 });
  body.add(armL, armR, legL, legR);

  const headY = 0.66;
  body.add(box(0.3, 0.28, 0.28, fur, 0, headY, 0.4));
  body.add(box(0.15, 0.1, 0.1, mat(lighten(a.skin, 0.18)), 0, headY - 0.06, 0.56));
  body.add(box(0.04, 0.03, 0.03, mat('#e08a9a'), 0, headY - 0.02, 0.6)); // nose
  body.add(cone(0.08, 0.16, fur, -0.1, headY + 0.2, 0.4));
  body.add(cone(0.08, 0.16, fur, 0.1, headY + 0.2, 0.4));
  addEyes(body, a, headY + 0.02, 0.545, 0.08, 0.07);

  body.add(box(0.32, 0.07, 0.14, collar, 0, headY - 0.14, 0.26));

  // Tail: three segments curling up and back.
  const tail = new THREE.Group();
  tail.position.set(0, 0.56, -0.32);
  tail.add(box(0.09, 0.09, 0.2, fur, 0, 0.04, -0.09));
  tail.add(box(0.08, 0.18, 0.08, fur, 0, 0.16, -0.18));
  tail.add(box(0.08, 0.08, 0.16, fur, 0, 0.27, -0.24));
  body.add(tail);

  addPattern(body, a.pattern, marks, 'cat');

  const { left, right } = buildWings(a.wings, a.wingColor, 0.95);
  left.position.set(-0.09, 0.68, -0.05);
  right.position.set(0.09, 0.68, -0.05);
  body.add(left, right);

  addAccessory(body, a, headY, 0.55);

  const attackFx = buildSwipeFx(lighten(a.eyes, 0.55));
  body.add(attackFx);

  return {
    root,
    kind: 'cat',
    strideScale: 1,
    body,
    legL,
    legR,
    armL,
    armR,
    wingL: left,
    wingR: right,
    hover: 0,
    attackFx,
    heldItem: null,
  };
}

// -------------------------------------------------------------------- dragon

function buildDragon(a: Appearance): Avatar {
  const scales = mat(a.skin);
  const marks = mat(a.hairColor);
  const belly = mat(a.shirt);
  const horn = mat(lighten(a.skin, -0.3));

  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const legL = limb(0.2, 0.44, 0.24, scales, { x: -0.16, y: 0.52 });
  const legR = limb(0.2, 0.44, 0.24, scales, { x: 0.16, y: 0.52 });
  legL.add(box(0.24, 0.1, 0.3, scales, 0, -0.47, 0.05));
  legR.add(box(0.24, 0.1, 0.3, scales, 0, -0.47, 0.05));
  body.add(legL, legR);

  body.add(box(0.5, 0.52, 0.44, scales, 0, 0.82, 0));
  body.add(box(0.3, 0.38, 0.06, belly, 0, 0.8, 0.23));

  const armL = limb(0.13, 0.32, 0.14, scales, { x: -0.3, y: 1.0 });
  const armR = limb(0.13, 0.32, 0.14, scales, { x: 0.3, y: 1.0 });
  body.add(armL, armR);

  const headY = 1.3;
  body.add(box(0.36, 0.32, 0.36, scales, 0, headY, 0.06));
  body.add(box(0.22, 0.18, 0.22, scales, 0, headY - 0.05, 0.31));
  body.add(box(0.05, 0.04, 0.04, mat('#2c2622'), -0.06, headY - 0.02, 0.42));
  body.add(box(0.05, 0.04, 0.04, mat('#2c2622'), 0.06, headY - 0.02, 0.42));
  addEyes(body, a, headY + 0.05, 0.245, 0.1, 0.075);

  const hornL = cone(0.06, 0.24, horn, -0.11, headY + 0.24, -0.02);
  const hornR = cone(0.06, 0.24, horn, 0.11, headY + 0.24, -0.02);
  hornL.rotation.x = 0.5;
  hornR.rotation.x = 0.5;
  body.add(hornL, hornR);

  // Spines down the back, then a tail that tapers away.
  for (let i = 0; i < 3; i++) {
    body.add(cone(0.05, 0.16, horn, 0, 1.1 - i * 0.02, -0.06 - i * 0.13));
  }
  const tail = new THREE.Group();
  tail.position.set(0, 0.74, -0.24);
  tail.add(box(0.2, 0.2, 0.24, scales, 0, -0.02, -0.12));
  tail.add(box(0.15, 0.15, 0.22, scales, 0, -0.08, -0.32));
  tail.add(box(0.1, 0.1, 0.2, scales, 0, -0.15, -0.5));
  tail.add(cone(0.09, 0.16, horn, 0, -0.15, -0.64));
  body.add(tail);

  addPattern(body, a.pattern, marks, 'dragon');

  // Hatchling wings: present, but far too small to lift anything.
  const { left, right } = buildWings(a.wings, a.wingColor, 0.8);
  left.position.set(-0.12, 1.02, -0.2);
  right.position.set(0.12, 1.02, -0.2);
  body.add(left, right);

  addAccessory(body, a, headY, 0.86);

  const attackFx = buildFireFx();
  body.add(attackFx);

  return {
    root,
    kind: 'dragon',
    strideScale: 1,
    body,
    legL,
    legR,
    armL,
    armR,
    wingL: left,
    wingR: right,
    hover: 0,
    attackFx,
    heldItem: null,
  };
}

// ------------------------------------------------------------------- pieces

function effectMaterial(opacity = 0.9): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

function effectPart(
  geo: THREE.BufferGeometry,
  color: string,
  position = new THREE.Vector3(),
  rotation = new THREE.Euler(),
  scale = new THREE.Vector3(1, 1, 1),
): Part {
  geo.applyMatrix4(
    new THREE.Matrix4().compose(
      position,
      new THREE.Quaternion().setFromEuler(rotation),
      scale,
    ),
  );
  return { geo, color };
}

function mergedEffect(parts: Part[], opacity = 0.9): THREE.Mesh {
  return new THREE.Mesh(mergeParts(parts), effectMaterial(opacity));
}

function buildSwipeFx(color: string): THREE.Mesh {
  const parts: Part[] = [];
  for (let i = 0; i < 3; i++) {
    parts.push(effectPart(
      new THREE.TorusGeometry(0.2 + i * 0.055, 0.016, 4, 18, Math.PI * 0.72),
      color,
      new THREE.Vector3(0, (i - 1) * 0.065, 0),
      new THREE.Euler(0, 0, -0.35 - i * 0.05),
    ));
  }
  const effect = mergedEffect(parts, 0.85);
  effect.position.set(-0.04, 0.58, 0.72);
  effect.visible = false;
  return effect;
}

function buildSpellFx(color: string): THREE.Mesh {
  const parts: Part[] = [effectPart(new THREE.OctahedronGeometry(0.12), color)];
  for (const scale of [0.18, 0.26]) {
    parts.push(effectPart(
      new THREE.TorusGeometry(scale, 0.018, 4, 16),
      color,
      new THREE.Vector3(),
      new THREE.Euler(0, 0, scale * 5),
    ));
  }
  const effect = mergedEffect(parts);
  effect.position.set(0.12, 0.92, 0.78);
  effect.visible = false;
  return effect;
}

function buildFireFx(): THREE.Mesh {
  const parts: Part[] = [
    effectPart(
      new THREE.CylinderGeometry(0.22, 0.045, 0.9, 8),
      '#ff6a24',
      new THREE.Vector3(0, 0, 0.44),
      new THREE.Euler(Math.PI / 2, 0, 0),
    ),
    effectPart(
      new THREE.CylinderGeometry(0.11, 0.025, 0.68, 7),
      '#ffe66f',
      new THREE.Vector3(0, 0, 0.34),
      new THREE.Euler(Math.PI / 2, 0, 0),
    ),
  ];
  for (const [x, y, z, size] of [
    [-0.12, 0.07, 0.76, 0.07],
    [0.13, -0.05, 0.88, 0.055],
    [0.02, 0.11, 1.0, 0.045],
  ] as const) {
    parts.push(effectPart(
      new THREE.OctahedronGeometry(size),
      '#ffb229',
      new THREE.Vector3(x, y, z),
    ));
  }
  const effect = mergedEffect(parts, 0.82);
  effect.position.set(0, 1.25, 0.42);
  effect.visible = false;
  return effect;
}

function addEyes(
  body: THREE.Group,
  a: Appearance,
  y: number,
  z: number,
  spread: number,
  size = 0.06,
): void {
  const eye = mat(a.eyes);
  body.add(box(size, size, 0.02, eye, -spread, y + 0.03, z));
  body.add(box(size, size, 0.02, eye, spread, y + 0.03, z));
}

function addHair(body: THREE.Group, a: Appearance, headY: number): void {
  const hair = mat(a.hairColor);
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
        puff.castShadow = true;
        body.add(puff);
      }
      break;
    }
    case 'mohawk':
      body.add(box(0.1, 0.22, 0.34, hair, 0, top + 0.08, 0));
      break;
  }
}

/** `torsoY` is where a backpack or scarf should sit on this body. */
function addAccessory(body: THREE.Group, a: Appearance, headY: number, torsoY: number): void {
  const acc = mat(a.accessoryColor);
  const front = a.kind === 'cat' ? 0.4 : 0;
  switch (a.accessory) {
    case 'none':
      break;
    case 'cap':
      body.add(box(0.38, 0.12, 0.36, acc, 0, headY + 0.23, front));
      body.add(box(0.36, 0.04, 0.18, acc, 0, headY + 0.17, front + 0.24));
      break;
    case 'glasses':
      body.add(box(0.11, 0.09, 0.02, acc, -0.08, headY + 0.03, front + 0.18));
      body.add(box(0.11, 0.09, 0.02, acc, 0.08, headY + 0.03, front + 0.18));
      body.add(box(0.06, 0.02, 0.02, acc, 0, headY + 0.03, front + 0.18));
      break;
    case 'headband':
      body.add(box(0.36, 0.07, 0.34, acc, 0, headY + 0.13, front));
      break;
    case 'backpack':
      body.add(box(0.32, 0.36, 0.16, acc, 0, torsoY, a.kind === 'cat' ? -0.34 : -0.24));
      break;
    case 'scarf':
      body.add(box(0.38, 0.1, 0.3, acc, 0, headY - 0.22, front * 0.7));
      body.add(box(0.12, 0.28, 0.06, acc, 0.08, headY - 0.38, front * 0.7 + 0.14));
      break;
  }
}

function addPattern(
  body: THREE.Group,
  pattern: Pattern,
  marks: THREE.Material,
  kind: 'cat' | 'dragon',
): void {
  const onCat = kind === 'cat';
  switch (pattern) {
    case 'solid':
      break;
    case 'tabby':
      for (const z of [-0.2, -0.04, 0.12]) {
        body.add(box(0.36, 0.06, 0.07, marks, 0, onCat ? 0.65 : 1.09, z));
      }
      break;
    case 'patches':
      if (onCat) {
        body.add(box(0.36, 0.16, 0.2, marks, 0, 0.56, -0.16));
        body.add(box(0.2, 0.2, 0.1, marks, 0.1, 0.68, 0.44));
      } else {
        body.add(box(0.52, 0.2, 0.2, marks, 0, 0.92, -0.12));
        body.add(box(0.2, 0.18, 0.2, marks, -0.12, 1.36, 0.08));
      }
      break;
    case 'tuxedo':
      body.add(box(0.2, 0.22, 0.14, marks, 0, 0.5, onCat ? 0.28 : 0.22));
      body.add(box(0.13, 0.12, 0.13, marks, -0.12, 0.06, onCat ? 0.2 : 0));
      body.add(box(0.13, 0.12, 0.13, marks, 0.12, 0.06, onCat ? 0.2 : 0));
      break;
    case 'spots':
      for (const [x, y, z] of [
        [0.2, 0.95, -0.1], [-0.18, 0.86, 0.06], [0.14, 0.72, 0.12], [-0.2, 1.0, -0.16],
      ] as const) {
        body.add(box(0.11, 0.11, 0.11, marks, x, onCat ? y - 0.35 : y, z));
      }
      break;
  }
}

function buildWings(
  style: WingStyle,
  color: string,
  scale: number,
): { left: THREE.Group; right: THREE.Group } {
  const material = new THREE.MeshLambertMaterial({
    color,
    transparent: true,
    opacity: style === 'bat' ? 0.95 : 0.78,
    side: THREE.DoubleSide,
  });

  const makeSide = (dir: 1 | -1): THREE.Group => {
    const g = new THREE.Group();
    const parts: THREE.Mesh[] = [];

    if (style === 'butterfly') {
      const upper = new THREE.Mesh(new THREE.CircleGeometry(0.32, 12), material);
      upper.position.set(dir * 0.3, 0.16, 0);
      upper.scale.set(1, 1.15, 1);
      const lower = new THREE.Mesh(new THREE.CircleGeometry(0.22, 12), material);
      lower.position.set(dir * 0.24, -0.18, 0);
      parts.push(upper, lower);
    } else if (style === 'dragonfly') {
      for (const [i, y] of [0.12, -0.1].entries()) {
        const w = new THREE.Mesh(new THREE.CircleGeometry(0.3, 10), material);
        w.position.set(dir * (0.34 + i * 0.04), y, 0);
        w.scale.set(1.25, 0.34, 1);
        parts.push(w);
      }
    } else if (style === 'feather') {
      for (let i = 0; i < 3; i++) {
        const f = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.1, 0.03), material);
        f.position.set(dir * (0.2 + i * 0.06), 0.14 - i * 0.13, -i * 0.02);
        f.rotation.z = dir * (0.35 - i * 0.25);
        parts.push(f);
      }
    } else {
      // Bat: a membrane with two visible finger bones.
      const membrane = new THREE.Mesh(new THREE.CircleGeometry(0.32, 8), material);
      membrane.position.set(dir * 0.28, 0.02, 0);
      membrane.scale.set(1.1, 0.9, 1);
      parts.push(membrane);
      for (let i = 0; i < 2; i++) {
        const bone = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.035, 0.035), material);
        bone.position.set(dir * 0.24, 0.1 - i * 0.16, 0.01);
        bone.rotation.z = dir * (0.3 - i * 0.4);
        parts.push(bone);
      }
    }

    for (const p of parts) g.add(p);
    g.scale.setScalar(scale);
    return g;
  };

  return { left: makeSide(-1), right: makeSide(1) };
}

/** Nudge a hex colour lighter (positive) or darker (negative). */
function lighten(hex: string, amount: number): string {
  const c = new THREE.Color(hex);
  const target = amount >= 0 ? 1 : 0;
  c.r += (target - c.r) * Math.abs(amount);
  c.g += (target - c.g) * Math.abs(amount);
  c.b += (target - c.b) * Math.abs(amount);
  return `#${c.getHexString()}`;
}

export interface AvatarAnimation {
  /** Distance-driven walk phase. */
  walkPhase: number;
  /** Eased 0..1 movement blend. */
  moveWeight: number;
  /** Scaled simulation clock, capped by the renderer for readable fast-forward. */
  motionTime: number;
  /** Wall clock used only for idle life while paused. */
  idleTime: number;
  attackProgress: number | null;
  searchProgress: number | null;
  workProgress: number | null;
  hurtAmount: number;
}

export function animateAvatar(avatar: Avatar, animation: AvatarAnimation): void {
  const {
    walkPhase,
    motionTime,
    idleTime,
    attackProgress,
    searchProgress,
    workProgress,
  } = animation;
  const moveWeight = Math.max(0, Math.min(1, animation.moveWeight));
  const restWeight = 1 - moveWeight;
  const swing = Math.sin(walkPhase) * 0.7 * moveWeight;
  avatar.legL.rotation.x = swing;
  avatar.legR.rotation.x = -swing;
  avatar.armL.rotation.x = -swing * 0.8;
  avatar.armR.rotation.x = swing * 0.8;
  avatar.legL.rotation.z = 0;
  avatar.legR.rotation.z = 0;
  avatar.armL.rotation.z = 0;
  avatar.armR.rotation.z = 0;

  const idle = Math.sin(idleTime * 1.35);
  const breath = Math.sin(idleTime * 2.1 + 0.8);
  avatar.body.rotation.set(0, 0, idle * 0.022 * restWeight);
  // Small, species-shaped rests keep a group from reading as statues.
  if (avatar.kind === 'human') {
    avatar.armL.rotation.z = (0.04 + idle * 0.025) * restWeight;
    avatar.armR.rotation.z = (-0.04 - idle * 0.025) * restWeight;
  } else if (avatar.kind === 'cat') {
    avatar.legL.rotation.x += breath * 0.025 * restWeight;
    avatar.legR.rotation.x -= breath * 0.025 * restWeight;
  } else if (avatar.kind === 'fairy') {
    avatar.legL.rotation.x += (0.08 + idle * 0.04) * restWeight;
    avatar.legR.rotation.x -= (0.08 + idle * 0.04) * restWeight;
  } else {
    avatar.armL.rotation.x += breath * 0.035 * restWeight;
    avatar.armR.rotation.x -= breath * 0.035 * restWeight;
    avatar.body.rotation.z *= 0.55;
  }

  // Wings use simulation time, while the subtler body sway above stays alive
  // on wall time when the game is paused.
  const idleBeat = Math.sin(motionTime * 5.2);
  const walkBeat = Math.sin(walkPhase * 3);
  const beat = idleBeat + (walkBeat - idleBeat) * moveWeight;
  if (avatar.wingL && avatar.wingR) {
    const idleAmount = avatar.hover > 0 ? 0.25 : 0.08;
    const moveAmount = avatar.hover > 0 ? 0.55 : 0.18;
    const wingAmount = idleAmount + (moveAmount - idleAmount) * moveWeight;
    avatar.wingL.rotation.z = -beat * wingAmount;
    avatar.wingR.rotation.z = beat * wingAmount;
  }
  const bob =
    avatar.hover > 0
      ? beat * 0.06
      : -Math.abs(Math.sin(walkPhase)) * 0.04 * moveWeight +
        breath * 0.012 * restWeight;
  avatar.body.position.set(0, avatar.hover + bob, 0);

  if (avatar.attackFx) {
    avatar.attackFx.visible = false;
    avatar.attackFx.scale.setScalar(1);
    avatar.attackFx.rotation.set(0, 0, 0);
  }
  if (searchProgress !== null && attackProgress === null) {
    const rummage = Math.sin(searchProgress * Math.PI * 6);
    avatar.body.rotation.x = 0.24;
    avatar.body.position.y -= 0.12;
    avatar.armL.rotation.x = -1.05 + rummage * 0.2;
    avatar.armR.rotation.x = -1.05 - rummage * 0.2;
    avatar.armL.rotation.z = 0.12;
    avatar.armR.rotation.z = -0.12;
    avatar.legL.rotation.x = 0.14;
    avatar.legR.rotation.x = -0.14;
  }

  if (workProgress !== null) {
    const t = Math.max(0, Math.min(1, workProgress));
    const hammer = Math.pow(1 - t, 2);
    avatar.armR.rotation.x = 0.35 - hammer * 2.2;
    avatar.armR.rotation.z = -hammer * 0.28;
    avatar.armL.rotation.x = -hammer * 0.55;
    avatar.body.rotation.x = hammer * 0.08;
    avatar.body.rotation.y = hammer * 0.18;
  }

  if (attackProgress !== null) {
    const t = Math.max(0, Math.min(1, attackProgress));
    // Damage already lands in the simulation. Begin on the impact pose and
    // recover from it so the visible contact does not trail the hit.
    const strike = Math.pow(1 - t, 2);

    if (avatar.kind === 'human') {
      avatar.armR.rotation.x = 0.45 - strike * 2.45;
      avatar.armR.rotation.z = -strike * 0.34;
      avatar.armL.rotation.x -= strike * 0.35;
      avatar.body.rotation.y = strike * 0.34;
      avatar.body.rotation.z -= strike * 0.08;
    } else if (avatar.kind === 'cat') {
      avatar.armR.rotation.x = -strike * 1.75;
      avatar.armR.rotation.z = -strike * 0.95;
      avatar.armL.rotation.x = strike * 0.35;
      avatar.body.rotation.y = -strike * 0.28;
      avatar.body.position.z = strike * 0.12;
      if (avatar.attackFx) {
        avatar.attackFx.visible = t < 0.68;
        avatar.attackFx.rotation.z = -0.8 + t * 1.65;
        avatar.attackFx.scale.setScalar(0.72 + strike * 0.45);
      }
    } else if (avatar.kind === 'fairy') {
      avatar.armR.rotation.x = -strike * 1.65;
      avatar.armR.rotation.z = -strike * 0.28;
      avatar.armL.rotation.x = -strike * 0.75;
      avatar.body.rotation.y = strike * 0.25;
      if (avatar.attackFx) {
        avatar.attackFx.visible = t < 0.78;
        avatar.attackFx.rotation.z = t * 5;
        avatar.attackFx.scale.setScalar(0.45 + strike * 1.05);
      }
    } else {
      avatar.armL.rotation.x = -strike * 0.55;
      avatar.armR.rotation.x = -strike * 0.55;
      avatar.body.rotation.x = -strike * 0.22;
      avatar.body.position.z = strike * 0.08;
      if (avatar.attackFx) {
        avatar.attackFx.visible = t < 0.74;
        avatar.attackFx.scale.set(
          0.72 + strike * 0.38,
          0.72 + strike * 0.38,
          0.25 + strike,
        );
      }
    }
  }

  const hurt = Math.max(0, Math.min(1, animation.hurtAmount));
  avatar.body.position.z -= hurt * 0.16;
  avatar.body.rotation.x += hurt * 0.12;
  avatar.body.rotation.z += hurt * 0.08;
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
