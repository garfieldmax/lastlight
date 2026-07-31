import * as THREE from 'three';
import type { Appearance, Pattern, WingStyle } from './appearance';
import {
  clipFor,
  envelope,
  IMPACT_T,
  PoseBuffer,
  sampleClip,
  type BodyKey,
} from './clips';
import { mergeParts, type Part } from './geo';

/**
 * Everything is boxes. One model builder is shared by the character creator
 * preview and the in-world characters, so what you make is what you play.
 * Units are tiles: a default adult is ~1.7 tall. Models face +Z.
 *
 * A character is one skinned mesh, not a tree of twenty little ones. Parts are
 * authored in the local space of the bone that carries them, baked into the
 * skeleton's rest pose, and merged with their colours in the vertices. Every
 * vertex is weighted 1.0 to exactly one bone, so skinning is mathematically the
 * same thing as parenting the part to that bone — the identical model, in two
 * or three draw calls instead of twenty.
 *
 * Because the limbs are `Bone`s and a `Bone` is an `Object3D`, posing code and
 * anything that wants to hang an object off a limb work exactly as they did
 * when these were `Group`s.
 *
 * `ANIMATION.md` in the repo root is the design doc for all of this: why the rig
 * is procedural rather than imported, the gotchas, and the staged plan for what
 * comes next. Read it before changing how a character is built or posed, and
 * verify with `npm run poses`.
 */

/**
 * Order matters: it is the skeleton's bone index order.
 *
 * One superset for every body. A species that has no use for a bone simply
 * hangs no vertices off it, which costs a slot in the bone texture and buys
 * clips that can be written once and applied to anything — a clip channel for a
 * bone the body lacks is ignored rather than being an error.
 *
 * `spine`, `chest` and `neck` default to sitting on their parent's origin, so a
 * body that does not position them is shaped exactly as it was before they
 * existed. That is what let the joints be added without re-deriving every
 * number in the builders.
 */
export const BONE_NAMES = [
  'body',
  'spine',
  'chest',
  'neck',
  'head',
  'armL',
  'foreL',
  'armR',
  'foreR',
  'weapon',
  'legL',
  'shinL',
  'legR',
  'shinR',
  'wingL',
  'wingR',
  'tail1',
  'tail2',
  'tail3',
] as const;
export type BoneName = (typeof BONE_NAMES)[number];

/** Parent of each bone. `body` is the root and is parented to the avatar group. */
const BONE_PARENT: Record<BoneName, BoneName | null> = {
  body: null,
  spine: 'body',
  chest: 'spine',
  neck: 'chest',
  head: 'neck',
  armL: 'chest',
  foreL: 'armL',
  armR: 'chest',
  foreR: 'armR',
  weapon: 'foreR',
  legL: 'body',
  shinL: 'legL',
  legR: 'body',
  shinR: 'legR',
  wingL: 'chest',
  wingR: 'chest',
  tail1: 'body',
  tail2: 'tail1',
  tail3: 'tail2',
};

const BONE_INDEX = Object.fromEntries(BONE_NAMES.map((n, i) => [n, i])) as Record<
  BoneName,
  number
>;

export interface Avatar {
  root: THREE.Group;
  kind: Appearance['kind'];
  /** Relative stride length. Taller/larger bodies take fewer steps per pixel. */
  strideScale: number;
  /**
   * Every bone by name, posed by `animateAvatar` from clip data. On four-legged
   * bodies the "arms" are the front legs, which is what lets one walk clip give
   * a biped a stride and a quadruped a diagonal gait.
   */
  bones: Record<BoneName, THREE.Bone>;
  /** Which clip set to animate with. Usually the species; the zombie differs. */
  clipSet: BodyKey;
  /** The hips. Kept as its own handle because so much hangs off it. */
  body: THREE.Bone;
  /** False on bodies with no wings, so the flap layer can be skipped. */
  hasWings: boolean;
  /** Height the body floats at. Non-zero for the flyers. */
  hover: number;
  /** Species-specific transient effect: claws, spell burst or flame breath. */
  attackFx: THREE.Object3D | null;
  /** Typed handle for the weapon/tool supplied by the shared avatar builder. */
  heldItem: THREE.Object3D | null;
  /**
   * Drives the hurt flash, 0..1. Colours live in vertex attributes now, so
   * whitening `material.color` would multiply against them and do nothing.
   */
  setTint(amount: number): void;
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

/**
 * A Lambert material that reads its colours from the vertices and can be washed
 * to white by a uniform. Without a distinct cache key three can hand this a
 * program compiled for another material with the same parameters, and the
 * injection silently does nothing.
 */
function skinMaterial(extra: THREE.MeshLambertMaterialParameters = {}): {
  material: THREE.MeshLambertMaterial;
  tint: { value: number };
} {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, ...extra });
  const tint = { value: 0 };
  material.customProgramCacheKey = () => 'avatar-tint';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTint = tint;
    shader.vertexShader =
      'uniform float uTint;\n' +
      shader.vertexShader.replace(
        '#include <color_vertex>',
        `#include <color_vertex>
         vColor.rgb = mix( vColor.rgb, vec3( 1.0 ), uTint );`,
      );
  };
  return { material, tint };
}

// -------------------------------------------------------------- part helpers

/** A coloured box, positioned by its centre in the carrying bone's space. */
function box(w: number, h: number, d: number, color: string, x = 0, y = 0, z = 0): Part {
  const geo = new THREE.BoxGeometry(w, h, d);
  geo.translate(x, y, z);
  return { geo, color };
}

function cone(r: number, h: number, color: string, x = 0, y = 0, z = 0, rotX = 0): Part {
  const geo = new THREE.ConeGeometry(r, h, 5);
  if (rotX !== 0) geo.rotateX(rotX);
  geo.translate(x, y, z);
  return { geo, color };
}

/** Arbitrary geometry placed with a full transform. */
function shape(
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

/** A limb that rotates about its top end. For models that are not skinned. */
export function limb(
  w: number,
  h: number,
  d: number,
  material: THREE.Material,
  pivot: { x: number; y: number; z?: number },
): THREE.Group {
  const g = new THREE.Group();
  g.position.set(pivot.x, pivot.y, pivot.z ?? 0);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(0, -h / 2, 0);
  mesh.castShadow = true;
  g.add(mesh);
  return g;
}

// ----------------------------------------------------------------------- rig

/**
 * Culling a skinned mesh uses a bounding sphere measured in the bind pose, and
 * nothing recomputes it when a bone moves — so a wide swing near the edge of the
 * screen can cull a character that is still visible. Padding it is far cheaper
 * than turning frustum culling off.
 */
function inflateBounds(mesh: THREE.SkinnedMesh): void {
  const sphere = mesh.geometry.boundingSphere;
  if (sphere) sphere.radius *= 1.6;
}

/**
 * Collects the parts of one character against the bone that carries each, then
 * bakes and merges them. Parts are authored in bone-local space, so every
 * number here is the same number it was when these were nested groups.
 */
class Rig {
  readonly bones: Record<BoneName, THREE.Bone>;
  readonly order: THREE.Bone[] = [];
  /** Opaque body parts: one merged mesh. */
  private solid: Part[] = [];
  /**
   * Wing membranes, kept one mesh per side. Translucent surfaces blend in draw
   * order, and merging both wings into a single mesh would freeze that order to
   * whichever side happens to come first in the vertex buffer — so the far wing
   * drops out where it overlaps the near one. Two meshes let the renderer keep
   * sorting them back-to-front as the camera orbits, which is where nearly all
   * of the overlap is.
   */
  private film = new Map<BoneName, Part[]>();
  /** Anything that cannot merge — unlit or hideable — parented to its bone. */
  private loose: { bone: BoneName; object: THREE.Object3D }[] = [];
  /**
   * Where each bone rests, in `body` space rather than its parent's. Pivots
   * read as absolute positions on the model — the shoulder is at 1.2, full
   * stop — so inserting a joint between two others does not move anything or
   * require a single number to be re-derived. Parent-local positions are worked
   * out from these at build time.
   */
  private restPos = new Map<BoneName, THREE.Vector3>();
  /** Which frame each part was authored in, since not every part uses its own. */
  private frameOf = new WeakMap<Part, BoneName>();

  constructor() {
    this.bones = Object.fromEntries(
      BONE_NAMES.map((name) => {
        const bone = new THREE.Bone();
        bone.name = name;
        return [name, bone];
      }),
    ) as Record<BoneName, THREE.Bone>;
    for (const name of BONE_NAMES) this.order.push(this.bones[name]);
    for (const name of BONE_NAMES) {
      const parent = BONE_PARENT[name];
      if (parent) this.bones[parent].add(this.bones[name]);
    }
  }

  /**
   * Where a bone rests, in `body` space: the point the limb swings about, given
   * as a position on the model rather than an offset from its parent.
   */
  pivot(name: BoneName, x: number, y: number, z = 0): void {
    this.restPos.set(name, new THREE.Vector3(x, y, z));
  }

  /** Parts authored in this bone's own local space. Natural for limbs. */
  add(name: BoneName, ...parts: Part[]): void {
    this.addIn(name, name, ...parts);
  }

  /**
   * Parts authored in `frame`'s local space but deformed by `bone`. Almost
   * everything on the trunk is authored in `body` space and always has been, so
   * this is how a part moves onto a finer bone — the head onto `head`, the
   * torso onto `spine` — without its numbers changing.
   */
  addIn(frame: BoneName, bone: BoneName, ...parts: Part[]): void {
    for (const part of parts) {
      part.bone = BONE_INDEX[bone];
      this.frameOf.set(part, frame);
      this.solid.push(part);
    }
  }

  addFilm(name: BoneName, ...parts: Part[]): void {
    const side = this.film.get(name) ?? [];
    for (const part of parts) {
      part.bone = BONE_INDEX[name];
      this.frameOf.set(part, name);
      side.push(part);
    }
    this.film.set(name, side);
  }

  attach(name: BoneName, object: THREE.Object3D): void {
    this.loose.push({ bone: name, object });
  }

  /**
   * Bakes every part into the rest pose, binds the meshes and hands back the
   * assembled root. Must run with the root untransformed: the parts are baked
   * in the skeleton's rest space, and `root.scale` is applied on top afterwards
   * so a swing still deforms in unscaled space exactly as it used to.
   */
  build(wingStyle: { opacity: number } | null): {
    root: THREE.Group;
    setTint(amount: number): void;
  } {
    // Body-space rest positions become parent-local offsets.
    const zero = new THREE.Vector3();
    for (const name of BONE_NAMES) {
      const parent = BONE_PARENT[name];
      const here = this.restPos.get(name) ?? zero;
      const there = parent ? this.restPos.get(parent) ?? zero : zero;
      this.bones[name].position.subVectors(here, there);
    }

    const root = new THREE.Group();
    root.add(this.bones.body);
    root.updateMatrixWorld(true);

    const film = [...this.film.values()];
    for (const part of [...this.solid, ...film.flat()]) {
      // Baked through the frame the part was written in, not the bone that
      // deforms it. Skinning only needs the vertex to sit in rest space; which
      // bone carries it from there is independent.
      const frame = this.frameOf.get(part) ?? 'body';
      part.geo.applyMatrix4(this.bones[frame].matrixWorld);
    }

    const skeleton = new THREE.Skeleton(this.order);
    const tints: { value: number }[] = [];

    const solid = skinMaterial();
    tints.push(solid.tint);
    const mesh = new THREE.SkinnedMesh(
      mergeParts(this.solid, { skinned: true }),
      solid.material,
    );
    mesh.castShadow = true;
    root.add(mesh);
    mesh.bind(skeleton);
    inflateBounds(mesh);

    if (wingStyle && film.length > 0) {
      // Both sides share one material, as they did when they were two groups.
      const membrane = skinMaterial({
        transparent: true,
        opacity: wingStyle.opacity,
        side: THREE.DoubleSide,
      });
      tints.push(membrane.tint);
      for (const side of film) {
        const wing = new THREE.SkinnedMesh(
          mergeParts(side, { skinned: true }),
          membrane.material,
        );
        // Wings did not cast in-world before and must not start now; the creator
        // preview turns casting on for everything it is handed either way.
        wing.castShadow = false;
        root.add(wing);
        wing.bind(skeleton);
        inflateBounds(wing);
      }
    }

    for (const { bone, object } of this.loose) this.bones[bone].add(object);

    return {
      root,
      setTint: (amount: number) => {
        for (const t of tints) t.value = amount;
      },
    };
  }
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

/** Shared tail of every `build*`: assemble the rig and fill in the handles. */
function assemble(
  a: Appearance,
  rig: Rig,
  wings: { opacity: number } | null,
  extras: {
    hasWings: boolean;
    attackFx: THREE.Mesh | null;
    heldItem: THREE.Object3D | null;
  },
): Avatar {
  const { root, setTint } = rig.build(wings);
  return {
    root,
    kind: a.kind,
    strideScale: 1,
    bones: rig.bones,
    clipSet: a.kind as BodyKey,
    body: rig.bones.body,
    hasWings: extras.hasWings,
    hover: 0,
    attackFx: extras.attackFx,
    heldItem: extras.heldItem,
    setTint,
  };
}

// -------------------------------------------------------------------- people

function buildHuman(a: Appearance): Avatar {
  const rig = new Rig();

  rig.pivot('spine', 0, 0.72); // waist
  rig.pivot('chest', 0, 1.2); // shoulder line
  rig.pivot('neck', 0, 1.29);
  rig.pivot('head', 0, 1.34); // base of the skull, so a nod pivots there

  rig.pivot('legL', -0.13, 0.7);
  rig.pivot('legR', 0.13, 0.7);
  rig.pivot('shinL', -0.13, 0.39); // knee
  rig.pivot('shinR', 0.13, 0.39);
  rig.add('legL', box(0.17, 0.31, 0.19, a.pants, 0, -0.155, 0));
  rig.add('legR', box(0.17, 0.31, 0.19, a.pants, 0, -0.155, 0));
  rig.add('shinL', box(0.17, 0.31, 0.19, a.pants, 0, -0.155, 0));
  rig.add('shinR', box(0.17, 0.31, 0.19, a.pants, 0, -0.155, 0));
  rig.add('shinL', box(0.19, 0.1, 0.26, a.shoes, 0, -0.34, 0.03));
  rig.add('shinR', box(0.19, 0.1, 0.26, a.shoes, 0, -0.34, 0.03));

  rig.addIn('body', 'spine', box(0.46, 0.55, 0.27, a.shirt, 0, 0.98, 0));

  rig.pivot('armL', -0.3, 1.2);
  rig.pivot('armR', 0.3, 1.2);
  rig.pivot('foreL', -0.3, 0.92); // elbow
  rig.pivot('foreR', 0.3, 0.92);
  rig.pivot('weapon', 0.3, 0.64); // right-hand grip
  rig.add('armL', box(0.14, 0.28, 0.16, a.shirt, 0, -0.14, 0));
  rig.add('armR', box(0.14, 0.28, 0.16, a.shirt, 0, -0.14, 0));
  rig.add('foreL', box(0.14, 0.28, 0.16, a.shirt, 0, -0.14, 0));
  rig.add('foreR', box(0.14, 0.28, 0.16, a.shirt, 0, -0.14, 0));
  rig.add('foreL', box(0.15, 0.13, 0.17, a.skin, 0, -0.28, 0));
  rig.add('foreR', box(0.15, 0.13, 0.17, a.skin, 0, -0.28, 0));

  // Held items deliberately live in the shared builder: the creator preview
  // advertises the same combat silhouette the player gets in-world. They stay
  // separate objects rather than merging, because the zombie hides its stick.
  const stick = new THREE.Mesh(
    mergeParts([
      shape(
        new THREE.CylinderGeometry(0.045, 0.035, 0.24, 8),
        '#4d3423',
        new THREE.Vector3(0, -0.1, 0.03),
      ),
      shape(
        new THREE.CylinderGeometry(0.075, 0.045, 0.5, 10),
        '#9a683d',
        new THREE.Vector3(0, -0.47, 0.03),
      ),
      shape(
        new THREE.CylinderGeometry(0.052, 0.052, 0.05, 8),
        '#3c291d',
        new THREE.Vector3(0, 0.035, 0.03),
      ),
    ]),
    new THREE.MeshLambertMaterial({ vertexColors: true }),
  );
  stick.castShadow = true;
  const weapon = new THREE.Group();
  weapon.add(stick);
  rig.attach('weapon', weapon);

  rig.addIn('body', 'neck', box(0.14, 0.1, 0.18, a.skin, 0, 1.29, 0));
  const headY = 1.52;
  rig.addIn('body', 'head', box(0.34, 0.34, 0.32, a.skin, 0, headY, 0));
  addEyes(rig, a, headY, 0.165, 0.08);
  addHair(rig, a, headY);
  addAccessory(rig, a, headY, 1.02);

  return assemble(a, rig, null, { hasWings: false, attackFx: null, heldItem: weapon });
}

// --------------------------------------------------------------------- fairy

function buildFairy(a: Appearance): Avatar {
  const rig = new Rig();
  rig.bones.body.scale.setScalar(0.74);

  rig.pivot('spine', 0, 0.66);
  rig.pivot('chest', 0, 1.02);
  rig.pivot('neck', 0, 1.13);
  rig.pivot('head', 0, 1.18);

  rig.pivot('legL', -0.1, 0.62);
  rig.pivot('legR', 0.1, 0.62);
  rig.pivot('shinL', -0.1, 0.37);
  rig.pivot('shinR', 0.1, 0.37);
  rig.add('legL', box(0.12, 0.25, 0.13, a.skin, 0, -0.125, 0));
  rig.add('legR', box(0.12, 0.25, 0.13, a.skin, 0, -0.125, 0));
  rig.add('shinL', box(0.12, 0.25, 0.13, a.skin, 0, -0.125, 0));
  rig.add('shinR', box(0.12, 0.25, 0.13, a.skin, 0, -0.125, 0));
  rig.add('shinL', box(0.14, 0.08, 0.2, a.shoes, 0, -0.28, 0.02));
  rig.add('shinR', box(0.14, 0.08, 0.2, a.shoes, 0, -0.28, 0.02));

  // Bodice plus a flared skirt.
  rig.addIn('body', 'spine', box(0.34, 0.4, 0.22, a.shirt, 0, 0.86, 0));
  rig.addIn(
    'body',
    'spine',
    shape(
      new THREE.CylinderGeometry(0.16, 0.36, 0.34, 10),
      a.shirt,
      new THREE.Vector3(0, 0.63, 0),
    ),
  );

  rig.pivot('armL', -0.22, 1.02);
  rig.pivot('armR', 0.22, 1.02);
  rig.pivot('foreL', -0.22, 0.8);
  rig.pivot('foreR', 0.22, 0.8);
  rig.add('armL', box(0.1, 0.22, 0.11, a.skin, 0, -0.11, 0));
  rig.add('armR', box(0.1, 0.22, 0.11, a.skin, 0, -0.11, 0));
  rig.add('foreL', box(0.1, 0.22, 0.11, a.skin, 0, -0.11, 0));
  rig.add('foreR', box(0.1, 0.22, 0.11, a.skin, 0, -0.11, 0));

  const wand = new THREE.Group();
  const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.52, 0.035), mat('#77543c'));
  shaft.position.set(0, -0.38, 0);
  shaft.castShadow = true;
  wand.add(shaft);
  const wandTip = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.075),
    new THREE.MeshBasicMaterial({ color: lighten(a.wingColor, 0.45) }),
  );
  wandTip.position.y = -0.66;
  wand.add(wandTip);
  rig.attach('foreR', wand);

  const headY = 1.32;
  rig.addIn('body', 'neck', box(0.12, 0.09, 0.14, a.skin, 0, 1.13, 0));
  rig.addIn('body', 'head', box(0.32, 0.32, 0.3, a.skin, 0, headY, 0));
  addEyes(rig, a, headY, 0.155, 0.075);
  addHair(rig, a, headY);
  addAccessory(rig, a, headY, 0.9);

  rig.pivot('wingL', -0.07, 1.0, -0.14);
  rig.pivot('wingR', 0.07, 1.0, -0.14);
  const wings = addWings(rig, a.wings, a.wingColor, 0.9);

  const attackFx = buildSpellFx(lighten(a.wingColor, 0.45));
  rig.attach('body', attackFx);

  return assemble(a, rig, wings, { hasWings: true, attackFx, heldItem: wand });
}

// ----------------------------------------------------------------------- cat

function buildCat(a: Appearance): Avatar {
  const rig = new Rig();

  // A quadruped's trunk runs along Z, so the spine pivots at the hips and the
  // chest sits forward over the front legs rather than above anything.
  rig.pivot('spine', 0, 0.5, -0.28);
  rig.pivot('chest', 0, 0.5, 0.16);
  rig.pivot('neck', 0, 0.58, 0.28);
  rig.pivot('head', 0, 0.62, 0.32);

  rig.addIn('body', 'spine', box(0.34, 0.3, 0.62, a.skin, 0, 0.5, -0.02));

  // Front legs stand in for arms so the shared walk cycle gives a diagonal gait.
  rig.pivot('armL', -0.12, 0.4, 0.2);
  rig.pivot('armR', 0.12, 0.4, 0.2);
  rig.pivot('legL', -0.12, 0.4, -0.22);
  rig.pivot('legR', 0.12, 0.4, -0.22);
  rig.pivot('foreL', -0.12, 0.22, 0.2);
  rig.pivot('foreR', 0.12, 0.22, 0.2);
  rig.pivot('shinL', -0.12, 0.22, -0.22);
  rig.pivot('shinR', 0.12, 0.22, -0.22);
  rig.add('armL', box(0.11, 0.18, 0.12, a.skin, 0, -0.09, 0));
  rig.add('armR', box(0.11, 0.18, 0.12, a.skin, 0, -0.09, 0));
  rig.add('foreL', box(0.11, 0.18, 0.12, a.skin, 0, -0.09, 0));
  rig.add('foreR', box(0.11, 0.18, 0.12, a.skin, 0, -0.09, 0));
  rig.add('legL', box(0.12, 0.18, 0.13, a.skin, 0, -0.09, 0));
  rig.add('legR', box(0.12, 0.18, 0.13, a.skin, 0, -0.09, 0));
  rig.add('shinL', box(0.12, 0.18, 0.13, a.skin, 0, -0.09, 0));
  rig.add('shinR', box(0.12, 0.18, 0.13, a.skin, 0, -0.09, 0));

  const headY = 0.66;
  rig.addIn('body', 'head', box(0.3, 0.28, 0.28, a.skin, 0, headY, 0.4));
  rig.addIn('body', 'head', box(0.15, 0.1, 0.1, lighten(a.skin, 0.18), 0, headY - 0.06, 0.56));
  rig.addIn('body', 'head', box(0.04, 0.03, 0.03, '#e08a9a', 0, headY - 0.02, 0.6)); // nose
  rig.addIn('body', 'head', cone(0.08, 0.16, a.skin, -0.1, headY + 0.2, 0.4));
  rig.addIn('body', 'head', cone(0.08, 0.16, a.skin, 0.1, headY + 0.2, 0.4));
  addEyes(rig, a, headY + 0.02, 0.545, 0.08, 0.07);

  rig.addIn('body', 'neck', box(0.32, 0.07, 0.14, a.shirt, 0, headY - 0.14, 0.26));

  // Tail: three segments curling up and back, now jointed so it can sway.
  rig.pivot('tail1', 0, 0.56, -0.32);
  rig.pivot('tail2', 0, 0.66, -0.46);
  rig.pivot('tail3', 0, 0.78, -0.54);
  rig.addIn('body', 'tail1', box(0.09, 0.09, 0.2, a.skin, 0, 0.6, -0.41));
  rig.addIn('body', 'tail2', box(0.08, 0.18, 0.08, a.skin, 0, 0.72, -0.5));
  rig.addIn('body', 'tail3', box(0.08, 0.08, 0.16, a.skin, 0, 0.83, -0.56));

  addPattern(rig, a.pattern, a.hairColor, 'cat');

  rig.pivot('wingL', -0.09, 0.68, -0.05);
  rig.pivot('wingR', 0.09, 0.68, -0.05);
  const wings = addWings(rig, a.wings, a.wingColor, 0.95);

  addAccessory(rig, a, headY, 0.55);

  const attackFx = buildSwipeFx(lighten(a.eyes, 0.55));
  rig.attach('body', attackFx);

  return assemble(a, rig, wings, { hasWings: true, attackFx, heldItem: null });
}

// -------------------------------------------------------------------- dragon

function buildDragon(a: Appearance): Avatar {
  const rig = new Rig();
  const horn = lighten(a.skin, -0.3);

  rig.pivot('spine', 0, 0.6);
  rig.pivot('chest', 0, 1.0);
  rig.pivot('neck', 0, 1.16, 0.04);
  rig.pivot('head', 0, 1.2, 0.06);

  rig.pivot('legL', -0.16, 0.52);
  rig.pivot('legR', 0.16, 0.52);
  rig.pivot('shinL', -0.16, 0.3);
  rig.pivot('shinR', 0.16, 0.3);
  rig.add('legL', box(0.2, 0.22, 0.24, a.skin, 0, -0.11, 0));
  rig.add('legR', box(0.2, 0.22, 0.24, a.skin, 0, -0.11, 0));
  rig.add('shinL', box(0.2, 0.22, 0.24, a.skin, 0, -0.11, 0));
  rig.add('shinR', box(0.2, 0.22, 0.24, a.skin, 0, -0.11, 0));
  rig.add('shinL', box(0.24, 0.1, 0.3, a.skin, 0, -0.25, 0.05));
  rig.add('shinR', box(0.24, 0.1, 0.3, a.skin, 0, -0.25, 0.05));

  rig.addIn('body', 'spine', box(0.5, 0.52, 0.44, a.skin, 0, 0.82, 0));
  rig.addIn('body', 'spine', box(0.3, 0.38, 0.06, a.shirt, 0, 0.8, 0.23));

  rig.pivot('armL', -0.3, 1.0);
  rig.pivot('armR', 0.3, 1.0);
  rig.pivot('foreL', -0.3, 0.84);
  rig.pivot('foreR', 0.3, 0.84);
  rig.add('armL', box(0.13, 0.16, 0.14, a.skin, 0, -0.08, 0));
  rig.add('armR', box(0.13, 0.16, 0.14, a.skin, 0, -0.08, 0));
  rig.add('foreL', box(0.13, 0.16, 0.14, a.skin, 0, -0.08, 0));
  rig.add('foreR', box(0.13, 0.16, 0.14, a.skin, 0, -0.08, 0));

  const headY = 1.3;
  rig.addIn('body', 'head', box(0.36, 0.32, 0.36, a.skin, 0, headY, 0.06));
  rig.addIn('body', 'head', box(0.22, 0.18, 0.22, a.skin, 0, headY - 0.05, 0.31));
  rig.addIn('body', 'head', box(0.05, 0.04, 0.04, '#2c2622', -0.06, headY - 0.02, 0.42));
  rig.addIn('body', 'head', box(0.05, 0.04, 0.04, '#2c2622', 0.06, headY - 0.02, 0.42));
  addEyes(rig, a, headY + 0.05, 0.245, 0.1, 0.075);

  rig.addIn('body', 'head', cone(0.06, 0.24, horn, -0.11, headY + 0.24, -0.02, 0.5));
  rig.addIn('body', 'head', cone(0.06, 0.24, horn, 0.11, headY + 0.24, -0.02, 0.5));

  // Spines down the back, then a tail that tapers away.
  for (let i = 0; i < 3; i++) {
    rig.addIn('body', 'spine', cone(0.05, 0.16, horn, 0, 1.1 - i * 0.02, -0.06 - i * 0.13));
  }
  rig.pivot('tail1', 0, 0.74, -0.24);
  rig.pivot('tail2', 0, 0.68, -0.46);
  rig.pivot('tail3', 0, 0.62, -0.66);
  rig.addIn('body', 'tail1', box(0.2, 0.2, 0.24, a.skin, 0, 0.72, -0.36));
  rig.addIn('body', 'tail2', box(0.15, 0.15, 0.22, a.skin, 0, 0.66, -0.56));
  rig.addIn('body', 'tail3', box(0.1, 0.1, 0.2, a.skin, 0, 0.59, -0.74));
  rig.addIn('body', 'tail3', cone(0.09, 0.16, horn, 0, 0.59, -0.88));

  addPattern(rig, a.pattern, a.hairColor, 'dragon');

  // Hatchling wings: present, but far too small to lift anything.
  rig.pivot('wingL', -0.12, 1.02, -0.2);
  rig.pivot('wingR', 0.12, 1.02, -0.2);
  const wings = addWings(rig, a.wings, a.wingColor, 0.8);

  addAccessory(rig, a, headY, 0.86);

  const attackFx = buildFireFx();
  rig.attach('body', attackFx);

  return assemble(a, rig, wings, { hasWings: true, attackFx, heldItem: null });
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

function mergedEffect(parts: Part[], opacity = 0.9): THREE.Mesh {
  return new THREE.Mesh(mergeParts(parts), effectMaterial(opacity));
}

function buildSwipeFx(color: string): THREE.Mesh {
  const parts: Part[] = [];
  for (let i = 0; i < 3; i++) {
    parts.push(shape(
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
  const parts: Part[] = [shape(new THREE.OctahedronGeometry(0.12), color)];
  for (const scale of [0.18, 0.26]) {
    parts.push(shape(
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
    shape(
      new THREE.CylinderGeometry(0.22, 0.045, 0.9, 8),
      '#ff6a24',
      new THREE.Vector3(0, 0, 0.44),
      new THREE.Euler(Math.PI / 2, 0, 0),
    ),
    shape(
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
    parts.push(shape(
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

/**
 * Face and hair ride the `head` bone but keep their body-space numbers, so a
 * nod or a turn takes the whole face with it and no coordinate had to move.
 */
function addEyes(
  rig: Rig,
  a: Appearance,
  y: number,
  z: number,
  spread: number,
  size = 0.06,
): void {
  rig.addIn('body', 'head', box(size, size, 0.02, a.eyes, -spread, y + 0.03, z));
  rig.addIn('body', 'head', box(size, size, 0.02, a.eyes, spread, y + 0.03, z));
}

function addHair(rig: Rig, a: Appearance, headY: number): void {
  const hair = a.hairColor;
  const top = headY + 0.18;
  switch (a.hair) {
    case 'bald':
      break;
    case 'short':
      rig.addIn('body', 'head', box(0.36, 0.09, 0.34, hair, 0, top, 0));
      rig.addIn('body', 'head', box(0.36, 0.1, 0.06, hair, 0, top - 0.09, -0.15));
      break;
    case 'long':
      rig.addIn('body', 'head', box(0.36, 0.09, 0.34, hair, 0, top, 0));
      rig.addIn('body', 'head', box(0.34, 0.45, 0.1, hair, 0, headY - 0.06, -0.18));
      break;
    case 'ponytail':
      rig.addIn('body', 'head', box(0.36, 0.09, 0.34, hair, 0, top, 0));
      rig.addIn('body', 'head', box(0.14, 0.34, 0.14, hair, 0, headY - 0.02, -0.22));
      break;
    case 'bun':
      rig.addIn('body', 'head', box(0.36, 0.09, 0.34, hair, 0, top, 0));
      rig.addIn('body', 'head', box(0.2, 0.18, 0.18, hair, 0, top + 0.11, -0.06));
      break;
    case 'curly': {
      for (const [x, z] of [
        [-0.12, 0.1], [0.12, 0.1], [-0.12, -0.1], [0.12, -0.1], [0, 0],
      ] as const) {
        rig.addIn('body', 'head', shape(
          new THREE.SphereGeometry(0.13, 8, 6),
          hair,
          new THREE.Vector3(x, top + 0.03, z),
        ));
      }
      break;
    }
    case 'mohawk':
      rig.addIn('body', 'head', box(0.1, 0.22, 0.34, hair, 0, top + 0.08, 0));
      break;
  }
}

/** `torsoY` is where a backpack or scarf should sit on this body. */
function addAccessory(rig: Rig, a: Appearance, headY: number, torsoY: number): void {
  const acc = a.accessoryColor;
  const front = a.kind === 'cat' ? 0.4 : 0;
  switch (a.accessory) {
    case 'none':
      break;
    case 'cap':
      rig.addIn('body', 'head', box(0.38, 0.12, 0.36, acc, 0, headY + 0.23, front));
      rig.addIn('body', 'head', box(0.36, 0.04, 0.18, acc, 0, headY + 0.17, front + 0.24));
      break;
    case 'glasses':
      rig.addIn('body', 'head', box(0.11, 0.09, 0.02, acc, -0.08, headY + 0.03, front + 0.18));
      rig.addIn('body', 'head', box(0.11, 0.09, 0.02, acc, 0.08, headY + 0.03, front + 0.18));
      rig.addIn('body', 'head', box(0.06, 0.02, 0.02, acc, 0, headY + 0.03, front + 0.18));
      break;
    case 'headband':
      rig.addIn('body', 'head', box(0.36, 0.07, 0.34, acc, 0, headY + 0.13, front));
      break;
    case 'backpack':
      rig.addIn(
        'body',
        'spine',
        box(0.32, 0.36, 0.16, acc, 0, torsoY, a.kind === 'cat' ? -0.34 : -0.24),
      );
      break;
    case 'scarf':
      // Sits on the shoulders, not the skull: a scarf that swung with a head
      // turn would read as painted on.
      rig.addIn('body', 'chest', box(0.38, 0.1, 0.3, acc, 0, headY - 0.22, front * 0.7));
      rig.addIn(
        'body',
        'chest',
        box(0.12, 0.28, 0.06, acc, 0.08, headY - 0.38, front * 0.7 + 0.14),
      );
      break;
  }
}

/**
 * Markings ride `spine` so they stay stuck to the torso when it bends — except
 * the ones that land on a head, which have to ride the head or they slide off
 * the face on the first turn.
 */
function addPattern(rig: Rig, pattern: Pattern, marks: string, kind: 'cat' | 'dragon'): void {
  const onCat = kind === 'cat';
  const trunk = (part: Part): void => rig.addIn('body', 'spine', part);
  const skull = (part: Part): void => rig.addIn('body', 'head', part);
  switch (pattern) {
    case 'solid':
      break;
    case 'tabby':
      for (const z of [-0.2, -0.04, 0.12]) {
        trunk(box(0.36, 0.06, 0.07, marks, 0, onCat ? 0.65 : 1.09, z));
      }
      break;
    case 'patches':
      if (onCat) {
        trunk(box(0.36, 0.16, 0.2, marks, 0, 0.56, -0.16));
        skull(box(0.2, 0.2, 0.1, marks, 0.1, 0.68, 0.44));
      } else {
        trunk(box(0.52, 0.2, 0.2, marks, 0, 0.92, -0.12));
        skull(box(0.2, 0.18, 0.2, marks, -0.12, 1.36, 0.08));
      }
      break;
    case 'tuxedo':
      trunk(box(0.2, 0.22, 0.14, marks, 0, 0.5, onCat ? 0.28 : 0.22));
      trunk(box(0.13, 0.12, 0.13, marks, -0.12, 0.06, onCat ? 0.2 : 0));
      trunk(box(0.13, 0.12, 0.13, marks, 0.12, 0.06, onCat ? 0.2 : 0));
      break;
    case 'spots':
      for (const [x, y, z] of [
        [0.2, 0.95, -0.1], [-0.18, 0.86, 0.06], [0.14, 0.72, 0.12], [-0.2, 1.0, -0.16],
      ] as const) {
        trunk(box(0.11, 0.11, 0.11, marks, x, onCat ? y - 0.35 : y, z));
      }
      break;
  }
}

/** Adds both wings to the rig and reports the membrane opacity for the material. */
function addWings(
  rig: Rig,
  style: WingStyle,
  color: string,
  scale: number,
): { opacity: number } {
  for (const dir of [-1, 1] as const) {
    const name: BoneName = dir === -1 ? 'wingL' : 'wingR';
    rig.bones[name].scale.setScalar(scale);
    const parts: Part[] = [];

    if (style === 'butterfly') {
      parts.push(shape(
        new THREE.CircleGeometry(0.32, 12),
        color,
        new THREE.Vector3(dir * 0.3, 0.16, 0),
        new THREE.Euler(),
        new THREE.Vector3(1, 1.15, 1),
      ));
      parts.push(shape(
        new THREE.CircleGeometry(0.22, 12),
        color,
        new THREE.Vector3(dir * 0.24, -0.18, 0),
      ));
    } else if (style === 'dragonfly') {
      for (const [i, y] of [0.12, -0.1].entries()) {
        parts.push(shape(
          new THREE.CircleGeometry(0.3, 10),
          color,
          new THREE.Vector3(dir * (0.34 + i * 0.04), y, 0),
          new THREE.Euler(),
          new THREE.Vector3(1.25, 0.34, 1),
        ));
      }
    } else if (style === 'feather') {
      for (let i = 0; i < 3; i++) {
        parts.push(shape(
          new THREE.BoxGeometry(0.34, 0.1, 0.03),
          color,
          new THREE.Vector3(dir * (0.2 + i * 0.06), 0.14 - i * 0.13, -i * 0.02),
          new THREE.Euler(0, 0, dir * (0.35 - i * 0.25)),
        ));
      }
    } else {
      // Bat: a membrane with two visible finger bones.
      parts.push(shape(
        new THREE.CircleGeometry(0.32, 8),
        color,
        new THREE.Vector3(dir * 0.28, 0.02, 0),
        new THREE.Euler(),
        new THREE.Vector3(1.1, 0.9, 1),
      ));
      for (let i = 0; i < 2; i++) {
        parts.push(shape(
          new THREE.BoxGeometry(0.34, 0.035, 0.035),
          color,
          new THREE.Vector3(dir * 0.24, 0.1 - i * 0.16, 0.01),
          new THREE.Euler(0, 0, dir * (0.3 - i * 0.4)),
        ));
      }
    }

    rig.addFilm(name, ...parts);
  }
  return { opacity: style === 'bat' ? 0.95 : 0.78 };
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
  /**
   * 0..1 across the whole swing, with contact at `IMPACT_T` — anticipation
   * before it, follow-through after. Null when not swinging.
   */
  attackProgress: number | null;
  searchProgress: number | null;
  workProgress: number | null;
  hurtAmount: number;
  /** 0..1 collapse. Null while alive. */
  deathProgress?: number | null;
}

/** One buffer for the whole process: posing a crowd should not allocate. */
const POSE = new PoseBuffer(BONE_NAMES.length);
const IDLE_RATE = 1 / 4.65;
const TAU = Math.PI * 2;

/**
 * Blends the layers that are live this frame and writes the result to the bones.
 *
 * The order is: a locomotion base cross-faded between idle and walk, then any
 * one-shot overlays added on top of it. Overlays are additive and enveloped, so
 * a flinch during a hammer swing bends the result of the swing instead of
 * deleting it — which is what the old branch-per-action version did.
 */
export function animateAvatar(avatar: Avatar, animation: AvatarAnimation): void {
  const body = avatar.clipSet;
  const moveWeight = Math.max(0, Math.min(1, animation.moveWeight));

  POSE.reset();
  sampleClip(clipFor(body, 'idle'), animation.idleTime * IDLE_RATE, 1 - moveWeight, BONE_INDEX, POSE);
  sampleClip(clipFor(body, 'walk'), animation.walkPhase / TAU, moveWeight, BONE_INDEX, POSE);

  // Anything that commits the body to an action overrides the locomotion base
  // on the channels it touches. Adding instead would pile a swing on top of the
  // carry pose it is meant to be leaving and land nowhere near where it was
  // authored — the envelope handles the fade in and out either way.
  const { searchProgress, workProgress, attackProgress } = animation;
  if (searchProgress !== null && searchProgress !== undefined && attackProgress === null) {
    // Search loops for as long as the rummage lasts, so it is driven several
    // times over its own progress and faded at the ends.
    sampleClip(
      clipFor(body, 'search'),
      searchProgress * 4,
      envelope(searchProgress, 0.1, 0.15),
      BONE_INDEX,
      POSE,
      'over',
    );
  }
  if (workProgress !== null && workProgress !== undefined) {
    sampleClip(
      clipFor(body, 'work'),
      workProgress,
      envelope(workProgress, 0.08, 0.12),
      BONE_INDEX,
      POSE,
      'over',
    );
  }
  if (attackProgress !== null && attackProgress !== undefined) {
    sampleClip(
      clipFor(body, 'attack'),
      attackProgress,
      envelope(attackProgress, 0.05, 0.16),
      BONE_INDEX,
      POSE,
      'over',
    );
  }

  // A flinch is the one thing that should bend a pose rather than replace it:
  // being hit mid-swing has to show both.
  const hurt = Math.max(0, Math.min(1, animation.hurtAmount));
  if (hurt > 0) sampleClip(clipFor(body, 'hurt'), 0, hurt, BONE_INDEX, POSE);

  const dying = animation.deathProgress;
  if (dying !== null && dying !== undefined) {
    // A corpse should not keep breathing, so this takes over completely.
    const collapse = Math.max(0, Math.min(1, dying));
    sampleClip(clipFor(body, 'die'), collapse, 1, BONE_INDEX, POSE, 'over');
  }

  applyPose(avatar, animation, moveWeight);
}

/** Writes the blended buffer onto the bones, plus the procedural extras. */
function applyPose(avatar: Avatar, animation: AvatarAnimation, moveWeight: number): void {
  const bones = avatar.bones;
  for (let i = 0; i < BONE_NAMES.length; i++) {
    const k = i * 3;
    bones[BONE_NAMES[i]!].rotation.set(POSE.rot[k]!, POSE.rot[k + 1]!, POSE.rot[k + 2]!);
  }

  // Wings and hover stay procedural: they are continuous oscillations whose
  // rate is not the walk cycle's, and keyframing them would only quantise them.
  const idleBeat = Math.sin(animation.motionTime * 5.2);
  const walkBeat = Math.sin(animation.walkPhase * 3);
  const beat = idleBeat + (walkBeat - idleBeat) * moveWeight;
  if (avatar.hasWings) {
    const idleAmount = avatar.hover > 0 ? 0.25 : 0.08;
    const moveAmount = avatar.hover > 0 ? 0.55 : 0.18;
    const amount = idleAmount + (moveAmount - idleAmount) * moveWeight;
    bones.wingL.rotation.z = -beat * amount;
    bones.wingR.rotation.z = beat * amount;
  }

  const hoverBob = avatar.hover > 0 ? beat * 0.06 : 0;
  avatar.body.position.set(
    POSE.move[0]!,
    avatar.hover + hoverBob + POSE.move[1]!,
    POSE.move[2]!,
  );

  if (avatar.attackFx) {
    const t = animation.attackProgress;
    // The effect belongs to the strike, not the whole swing: it appears on
    // contact and dies off through the follow-through.
    const live = t !== null && t !== undefined && t >= IMPACT_T && t < IMPACT_T + 0.34;
    avatar.attackFx.visible = live;
    if (live) {
      const since = (t! - IMPACT_T) / 0.34;
      const punch = 1 - since;
      avatar.attackFx.rotation.set(0, 0, avatar.kind === 'fairy' ? since * 5 : -0.5 + since * 1.4);
      if (avatar.kind === 'dragon') {
        avatar.attackFx.scale.set(0.7 + punch * 0.4, 0.7 + punch * 0.4, 0.3 + punch);
      } else {
        avatar.attackFx.scale.setScalar(0.55 + punch * 0.7);
      }
    }
  }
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
