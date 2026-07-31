import type { BoneName } from './avatar';

/**
 * Animation as data.
 *
 * A clip is a list of keys; a key is a time and a set of per-bone rotation
 * offsets, in radians, relative to the rest pose. Layers stack: a walk, a hammer
 * swing and a flinch can all be live at once, instead of the last one written
 * winning. Locomotion and reactions are **added**; anything that commits the
 * body to an action **overrides** the channels it touches — see `BlendMode`.
 *
 * Sign conventions, which are worth knowing before authoring anything. Models
 * face +Z, limbs hang along -Y:
 *
 *   - a thigh or upper arm rotated **negative** on X swings **forward**
 *   - a shin rotated **positive** on X bends the knee (heel back), which is the
 *     only way a knee bends
 *   - a forearm rotated **negative** on X closes the elbow
 *   - `spine.y` twists the torso, `spine.x` leans it forward
 *   - **`armR.z` positive swings the right arm out from the body; negative
 *     tucks it across the chest.** The left arm is mirrored. Getting this
 *     backwards is what once put the character's weapon through their own face.
 *
 * Poses are written as `[x, y, z]` euler offsets. `move` translates the whole
 * body and is in tiles, not radians.
 *
 * Adding an animation is adding a clip here. It should not require touching
 * `avatar.ts`. See `ANIMATION.md`.
 */

export type Euler3 = readonly [number, number, number];

export interface Pose {
  rot?: Partial<Record<BoneName, Euler3>>;
  /** Whole-body translation, in tiles. */
  move?: Euler3;
}

export type EaseName = 'linear' | 'in' | 'out' | 'inOut';

export interface Key {
  t: number;
  pose: Pose;
  /** Easing applied across the interval that *starts* at this key. */
  ease?: EaseName;
}

export interface Clip {
  keys: Key[];
  /** Looping clips wrap from the last key back to the first. */
  loop?: boolean;
}

const EASE: Record<EaseName, (x: number) => number> = {
  linear: (x) => x,
  in: (x) => x * x,
  out: (x) => 1 - (1 - x) * (1 - x),
  inOut: (x) => (x < 0.5 ? 2 * x * x : 1 - 2 * (1 - x) * (1 - x)),
};

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

// ------------------------------------------------------------------ sampling

/**
 * Accumulates weighted clip output. One of these is reused every frame — posing
 * twenty characters should not allocate.
 */
export class PoseBuffer {
  readonly rot: Float32Array;
  readonly move = new Float32Array(3);

  constructor(boneCount: number) {
    this.rot = new Float32Array(boneCount * 3);
  }

  reset(): void {
    this.rot.fill(0);
    this.move.fill(0);
  }

  addRot(index: number, x: number, y: number, z: number, weight: number): void {
    const k = index * 3;
    this.rot[k]! += x * weight;
    this.rot[k + 1]! += y * weight;
    this.rot[k + 2]! += z * weight;
  }

  addMove(v: Euler3, weight: number): void {
    this.move[0]! += v[0] * weight;
    this.move[1]! += v[1] * weight;
    this.move[2]! += v[2] * weight;
  }

  /** Fades a channel from whatever is there toward the clip's value. */
  blendRot(index: number, x: number, y: number, z: number, weight: number): void {
    const k = index * 3;
    const keep = 1 - weight;
    this.rot[k] = this.rot[k]! * keep + x * weight;
    this.rot[k + 1] = this.rot[k + 1]! * keep + y * weight;
    this.rot[k + 2] = this.rot[k + 2]! * keep + z * weight;
  }

  blendMove(v: Euler3, weight: number): void {
    const keep = 1 - weight;
    this.move[0] = this.move[0]! * keep + v[0] * weight;
    this.move[1] = this.move[1]! * keep + v[1] * weight;
    this.move[2] = this.move[2]! * keep + v[2] * weight;
  }
}

/**
 * Samples one clip at `t` and adds it into the buffer at `weight`.
 *
 * `t` is 0..1 across the clip. Looping clips wrap, so a walk can be driven
 * straight off distance travelled and a one-shot straight off its progress.
 */
export type BlendMode =
  /** Adds to whatever is already in the buffer. For the locomotion base and
   *  for small reactions like a flinch, which should bend a pose, not replace
   *  one. */
  | 'add'
  /** Replaces the channels it touches, faded in by weight. Any clip that
   *  commits the body to something — a swing, a crouch, a collapse — has to
   *  override, or it would be added on top of the carry pose it is supposed to
   *  be leaving and land nowhere near where it was authored. */
  | 'over';

type RotMap = Partial<Record<BoneName, Euler3>>;
const EMPTY_ROT: RotMap = {};
const unionCache = new WeakMap<RotMap, WeakMap<RotMap, BoneName[]>>();

/**
 * The union of the bones two adjacent keys pose, memoised on the key objects.
 * Clip data is static and every frame samples the same handful of key pairs, so
 * this is a cache hit after the first frame and the sampler stops allocating.
 */
function posedBones(a: RotMap | undefined, b: RotMap | undefined): readonly BoneName[] {
  const ka = a ?? EMPTY_ROT;
  const kb = b ?? EMPTY_ROT;
  let inner = unionCache.get(ka);
  if (!inner) {
    inner = new WeakMap();
    unionCache.set(ka, inner);
  }
  let names = inner.get(kb);
  if (!names) {
    names = Object.keys(ka) as BoneName[];
    for (const name of Object.keys(kb) as BoneName[]) {
      if (!(name in ka)) names.push(name);
    }
    inner.set(kb, names);
  }
  return names;
}

export function sampleClip(
  clip: Clip,
  t: number,
  weight: number,
  boneIndex: Record<BoneName, number>,
  out: PoseBuffer,
  mode: BlendMode = 'add',
): void {
  if (weight <= 0) return;
  const keys = clip.keys;
  const n = keys.length;
  if (n === 0) return;

  const time = clip.loop ? ((t % 1) + 1) % 1 : clamp01(t);

  let i = 0;
  for (let k = 0; k < n; k++) {
    if (keys[k]!.t <= time) i = k;
    else break;
  }
  const a = keys[i]!;
  const wraps = i + 1 >= n;
  const b = wraps ? (clip.loop ? keys[0]! : a) : keys[i + 1]!;
  const span = (wraps ? (clip.loop ? 1 + keys[0]!.t : a.t) : b.t) - a.t;
  const u = EASE[a.ease ?? 'inOut'](span > 0 ? clamp01((time - a.t) / span) : 0);

  const ra = a.pose.rot;
  const rb = b.pose.rot;
  if (ra || rb) {
    // Walk the bones the two keys actually touch, not all of them: `Object.keys`
    // on the full index allocated an array per clip, per character, per frame,
    // and a clip typically poses a third of the skeleton.
    for (const name of posedBones(ra, rb)) {
      const va = ra?.[name];
      const vb = rb?.[name];
      if (!va && !vb) continue;
      const x0 = va ? va[0] : 0;
      const y0 = va ? va[1] : 0;
      const z0 = va ? va[2] : 0;
      const x1 = vb ? vb[0] : 0;
      const y1 = vb ? vb[1] : 0;
      const z1 = vb ? vb[2] : 0;
      const x = x0 + (x1 - x0) * u;
      const y = y0 + (y1 - y0) * u;
      const z = z0 + (z1 - z0) * u;
      if (mode === 'add') out.addRot(boneIndex[name], x, y, z, weight);
      else out.blendRot(boneIndex[name], x, y, z, weight);
    }
  }

  const ma = a.pose.move;
  const mb = b.pose.move;
  if (ma || mb) {
    const x0 = ma ? ma[0] : 0;
    const y0 = ma ? ma[1] : 0;
    const z0 = ma ? ma[2] : 0;
    const x1 = mb ? mb[0] : 0;
    const y1 = mb ? mb[1] : 0;
    const z1 = mb ? mb[2] : 0;
    const v: Euler3 = [x0 + (x1 - x0) * u, y0 + (y1 - y0) * u, z0 + (z1 - z0) * u];
    if (mode === 'add') out.addMove(v, weight);
    else out.blendMove(v, weight);
  }
}

/**
 * Fades a one-shot in and out so it does not pop on or off. Overlays are
 * additive, so an un-faded clip would snap the limb the instant it starts.
 */
export function envelope(t: number, rise = 0.12, fall = 0.25): number {
  if (t <= 0 || t >= 1) return 0;
  const up = rise > 0 ? clamp01(t / rise) : 1;
  const down = fall > 0 ? clamp01((1 - t) / fall) : 1;
  return Math.min(up, down);
}

// ------------------------------------------------------------------- library

export type ClipName =
  | 'idle'
  | 'walk'
  | 'attack'
  | 'work'
  | 'search'
  | 'hurt'
  | 'die';

/**
 * Which clip set a body animates with. Usually its species, but the zombie is
 * built on the human body and must not inherit the human's clips — it has no
 * weapon to swing and it does not walk, it shambles.
 */
export type BodyKey = 'human' | 'cat' | 'fairy' | 'dragon' | 'zombie';

type Library = Record<ClipName, Partial<Record<BodyKey, Clip>> & { any?: Clip }>;

/**
 * How a human stands and moves while armed.
 *
 * Both hands meet on the handle in front of the rear shoulder and the weapon
 * bone cocks the barrel upward behind the head. These angles were solved from
 * explicit wrist and barrel targets, so idle and walk must keep the arm
 * channels together; independently "swinging" either arm breaks the grip.
 */
const HUMAN_CARRY = {
  spine: [0.05, -0.08, 0],
  chest: [0.02, -0.04, 0],
  neck: [-0.05, 0, 0],
  head: [-0.07, 0.05, 0],
  armR: [-0.973, -0.246, 0.459],
  foreR: [-0.776, 0.839, -1.658],
  weapon: [-1.461, -0.158, -0.067],
  armL: [-0.974, -0.599, 1.055],
  foreL: [0.533, 0.159, 0.568],
} as const;

/** Rest: weight shifting, weapon up, breathing. Not a statue, not a pensioner. */
const IDLE_BIPED: Clip = {
  loop: true,
  keys: [
    {
      t: 0,
      pose: {
        rot: {
          ...HUMAN_CARRY,
          spine: [0.1, -0.08, 0],
          chest: [0.02, -0.05, 0.02],
        },
        move: [0.008, -0.008, 0],
      },
    },
    {
      t: 0.5,
      pose: {
        rot: {
          ...HUMAN_CARRY,
          spine: [0.07, -0.03, 0],
          chest: [0.05, -0.02, -0.02],
        },
        move: [-0.008, 0.008, 0],
      },
    },
  ],
};

const IDLE_CAT: Clip = {
  loop: true,
  keys: [
    {
      t: 0,
      pose: {
        rot: {
          spine: [0.015, 0, 0],
          head: [0.02, 0, 0],
          tail1: [-0.12, 0.1, 0],
          tail2: [-0.1, 0.16, 0],
          tail3: [-0.08, 0.2, 0],
        },
        move: [0, -0.005, 0],
      },
    },
    {
      t: 0.5,
      pose: {
        rot: {
          spine: [-0.015, 0, 0],
          head: [-0.02, 0.06, 0],
          tail1: [-0.16, -0.1, 0],
          tail2: [-0.14, -0.16, 0],
          tail3: [-0.12, -0.2, 0],
        },
        move: [0, 0.006, 0],
      },
    },
  ],
};

const IDLE_FAIRY: Clip = {
  loop: true,
  keys: [
    {
      t: 0,
      pose: {
        rot: {
          spine: [0.01, 0, 0],
          head: [0.02, 0, 0],
          legL: [-0.16, 0, 0.04],
          legR: [-0.12, 0, -0.04],
          shinL: [0.3, 0, 0],
          shinR: [0.22, 0, 0],
          armL: [0, 0, 0.12],
          armR: [0, 0, -0.12],
          foreL: [-0.2, 0, 0],
          foreR: [-0.2, 0, 0],
        },
      },
    },
    {
      t: 0.5,
      pose: {
        rot: {
          spine: [-0.01, 0, 0],
          head: [-0.02, 0.05, 0],
          legL: [-0.1, 0, 0.04],
          legR: [-0.18, 0, -0.04],
          shinL: [0.22, 0, 0],
          shinR: [0.32, 0, 0],
          armL: [0, 0, 0.16],
          armR: [0, 0, -0.16],
          foreL: [-0.26, 0, 0],
          foreR: [-0.26, 0, 0],
        },
      },
    },
  ],
};

const IDLE_DRAGON: Clip = {
  loop: true,
  keys: [
    {
      t: 0,
      pose: {
        rot: {
          spine: [0.02, 0, 0],
          head: [0.03, 0, 0],
          armL: [-0.15, 0, 0.1],
          armR: [-0.15, 0, -0.1],
          foreL: [-0.35, 0, 0],
          foreR: [-0.35, 0, 0],
          tail1: [0.04, 0.12, 0],
          tail2: [0.03, 0.16, 0],
          tail3: [0.02, 0.18, 0],
        },
        move: [0, -0.008, 0],
      },
    },
    {
      t: 0.5,
      pose: {
        rot: {
          spine: [-0.025, 0, 0],
          head: [-0.03, 0.07, 0],
          armL: [-0.2, 0, 0.13],
          armR: [-0.2, 0, -0.13],
          foreL: [-0.42, 0, 0],
          foreR: [-0.42, 0, 0],
          tail1: [0.04, -0.12, 0],
          tail2: [0.03, -0.16, 0],
          tail3: [0.02, -0.18, 0],
        },
        move: [0, 0.01, 0],
      },
    },
  ],
};

/**
 * An armed advance, not a stroll. Phase 0 is left-foot contact.
 *
 * The hands stay locked together on the weapon, so the stride gets its rhythm
 * from a long leg throw, a hard knee fold through swing so the foot clears, a
 * shoulder counter-rotation against the hips, and a real drop onto each
 * contact.
 */
const WALK_BIPED: Clip = {
  loop: true,
  keys: [
    {
      t: 0,
      pose: {
        rot: {
          ...HUMAN_CARRY,
          legL: [-0.72, 0, 0],
          shinL: [0.14, 0, 0],
          legR: [0.56, 0, 0],
          shinR: [0.3, 0, 0],
          spine: [0.14, 0.16, 0],
          chest: [0.03, -0.14, 0],
          head: [-0.12, -0.04, 0],
        },
        move: [0, -0.045, 0],
        },
      ease: 'out',
    },
    {
      t: 0.25,
      pose: {
        rot: {
          ...HUMAN_CARRY,
          legL: [-0.04, 0, 0],
          shinL: [0.08, 0, 0],
          legR: [-0.24, 0, 0],
          shinR: [1.0, 0, 0],
          spine: [0.11, 0, 0],
          head: [-0.09, 0, 0],
        },
        move: [0, 0.03, 0],
      },
    },
    {
      t: 0.5,
      pose: {
        rot: {
          ...HUMAN_CARRY,
          legL: [0.56, 0, 0],
          shinL: [0.3, 0, 0],
          legR: [-0.72, 0, 0],
          shinR: [0.14, 0, 0],
          spine: [0.14, -0.16, 0],
          chest: [0.03, 0.14, 0],
          head: [-0.12, 0.04, 0],
        },
        move: [0, -0.045, 0],
      },
      ease: 'out',
    },
    {
      t: 0.75,
      pose: {
        rot: {
          ...HUMAN_CARRY,
          legL: [-0.24, 0, 0],
          shinL: [1.0, 0, 0],
          legR: [-0.04, 0, 0],
          shinR: [0.08, 0, 0],
          spine: [0.11, 0, 0],
          head: [-0.09, 0, 0],
        },
        move: [0, 0.03, 0],
      },
    },
  ],
};

/** Same skeleton, lighter and quicker, and the feet barely leave the ground. */
const WALK_FAIRY: Clip = {
  loop: true,
  keys: [
    {
      t: 0,
      pose: {
        rot: {
          legL: [-0.34, 0, 0.04],
          shinL: [0.18, 0, 0],
          legR: [0.24, 0, -0.04],
          shinR: [0.3, 0, 0],
          armL: [0.26, 0, 0.1],
          foreL: [-0.28, 0, 0],
          armR: [-0.26, 0, -0.1],
          foreR: [-0.36, 0, 0],
          spine: [0, 0.05, 0],
        },
        move: [0, 0.012, 0],
      },
    },
    {
      t: 0.25,
      pose: {
        rot: {
          legL: [-0.04, 0, 0.04],
          shinL: [0.14, 0, 0],
          legR: [-0.16, 0, -0.04],
          shinR: [0.6, 0, 0],
          armL: [0, 0, 0.1],
          foreL: [-0.24, 0, 0],
          armR: [0, 0, -0.1],
          foreR: [-0.28, 0, 0],
        },
        move: [0, -0.014, 0],
      },
    },
    {
      t: 0.5,
      pose: {
        rot: {
          legL: [0.24, 0, 0.04],
          shinL: [0.3, 0, 0],
          legR: [-0.34, 0, -0.04],
          shinR: [0.18, 0, 0],
          armL: [-0.26, 0, 0.1],
          foreL: [-0.36, 0, 0],
          armR: [0.26, 0, -0.1],
          foreR: [-0.28, 0, 0],
          spine: [0, -0.05, 0],
        },
        move: [0, 0.012, 0],
      },
    },
    {
      t: 0.75,
      pose: {
        rot: {
          legL: [-0.16, 0, 0.04],
          shinL: [0.6, 0, 0],
          legR: [-0.04, 0, -0.04],
          shinR: [0.14, 0, 0],
          armL: [0, 0, 0.1],
          foreL: [-0.28, 0, 0],
          armR: [0, 0, -0.1],
          foreR: [-0.24, 0, 0],
        },
        move: [0, -0.014, 0],
      },
    },
  ],
};

/**
 * A diagonal gait: front-left travels with back-right. The "arms" are the front
 * legs on this body, which is why the same channel names still work.
 */
const WALK_CAT: Clip = {
  loop: true,
  keys: [
    {
      t: 0,
      pose: {
        rot: {
          armL: [-0.46, 0, 0],
          foreL: [0.3, 0, 0],
          legR: [-0.42, 0, 0],
          shinR: [0.34, 0, 0],
          armR: [0.4, 0, 0],
          foreR: [0.12, 0, 0],
          legL: [0.36, 0, 0],
          shinL: [0.14, 0, 0],
          spine: [0.03, 0, 0],
          head: [-0.03, 0, 0],
          tail1: [-0.14, 0.14, 0],
          tail2: [-0.12, 0.2, 0],
          tail3: [-0.1, 0.24, 0],
        },
        move: [0, -0.016, 0],
      },
    },
    {
      t: 0.25,
      pose: {
        rot: {
          armL: [0, 0, 0],
          foreL: [0.16, 0, 0],
          legR: [0, 0, 0],
          shinR: [0.2, 0, 0],
          armR: [-0.05, 0, 0],
          foreR: [0.5, 0, 0],
          legL: [-0.08, 0, 0],
          shinL: [0.6, 0, 0],
          spine: [-0.02, 0, 0],
          tail1: [-0.16, 0, 0],
          tail2: [-0.14, 0, 0],
          tail3: [-0.12, 0, 0],
        },
        move: [0, 0.014, 0],
      },
    },
    {
      t: 0.5,
      pose: {
        rot: {
          armL: [0.4, 0, 0],
          foreL: [0.12, 0, 0],
          legR: [0.36, 0, 0],
          shinR: [0.14, 0, 0],
          armR: [-0.46, 0, 0],
          foreR: [0.3, 0, 0],
          legL: [-0.42, 0, 0],
          shinL: [0.34, 0, 0],
          spine: [0.03, 0, 0],
          head: [-0.03, 0, 0],
          tail1: [-0.14, -0.14, 0],
          tail2: [-0.12, -0.2, 0],
          tail3: [-0.1, -0.24, 0],
        },
        move: [0, -0.016, 0],
      },
    },
    {
      t: 0.75,
      pose: {
        rot: {
          armL: [-0.05, 0, 0],
          foreL: [0.5, 0, 0],
          legR: [-0.08, 0, 0],
          shinR: [0.6, 0, 0],
          armR: [0, 0, 0],
          foreR: [0.16, 0, 0],
          legL: [0, 0, 0],
          shinL: [0.2, 0, 0],
          spine: [-0.02, 0, 0],
          tail1: [-0.16, 0, 0],
          tail2: [-0.14, 0, 0],
          tail3: [-0.12, 0, 0],
        },
        move: [0, 0.014, 0],
      },
    },
  ],
};

/** Heavier: shorter stride, more vertical drop, tail counterweighting. */
const WALK_DRAGON: Clip = {
  loop: true,
  keys: [
    {
      t: 0,
      pose: {
        rot: {
          legL: [-0.4, 0, 0],
          shinL: [0.2, 0, 0],
          legR: [0.34, 0, 0],
          shinR: [0.24, 0, 0],
          armL: [0.2, 0, 0.08],
          foreL: [-0.4, 0, 0],
          armR: [-0.24, 0, -0.08],
          foreR: [-0.48, 0, 0],
          spine: [0.06, 0.05, 0],
          head: [-0.06, 0, 0],
          tail1: [0.05, 0.16, 0],
          tail2: [0.04, 0.2, 0],
          tail3: [0.03, 0.22, 0],
        },
        move: [0, -0.028, 0],
      },
    },
    {
      t: 0.25,
      pose: {
        rot: {
          legL: [-0.02, 0, 0],
          shinL: [0.12, 0, 0],
          legR: [-0.14, 0, 0],
          shinR: [0.66, 0, 0],
          armL: [0, 0, 0.08],
          foreL: [-0.34, 0, 0],
          armR: [-0.02, 0, -0.08],
          foreR: [-0.36, 0, 0],
          spine: [0.04, 0, 0],
          tail1: [0.05, 0, 0],
          tail2: [0.04, 0, 0],
          tail3: [0.03, 0, 0],
        },
        move: [0, 0.018, 0],
      },
    },
    {
      t: 0.5,
      pose: {
        rot: {
          legL: [0.34, 0, 0],
          shinL: [0.24, 0, 0],
          legR: [-0.4, 0, 0],
          shinR: [0.2, 0, 0],
          armL: [-0.24, 0, 0.08],
          foreL: [-0.48, 0, 0],
          armR: [0.2, 0, -0.08],
          foreR: [-0.4, 0, 0],
          spine: [0.06, -0.05, 0],
          head: [-0.06, 0, 0],
          tail1: [0.05, -0.16, 0],
          tail2: [0.04, -0.2, 0],
          tail3: [0.03, -0.22, 0],
        },
        move: [0, -0.028, 0],
      },
    },
    {
      t: 0.75,
      pose: {
        rot: {
          legL: [-0.14, 0, 0],
          shinL: [0.66, 0, 0],
          legR: [-0.02, 0, 0],
          shinR: [0.12, 0, 0],
          armL: [-0.02, 0, 0.08],
          foreL: [-0.36, 0, 0],
          armR: [0, 0, -0.08],
          foreR: [-0.34, 0, 0],
          spine: [0.04, 0, 0],
          tail1: [0.05, 0, 0],
          tail2: [0.04, 0, 0],
          tail3: [0.03, 0, 0],
        },
        move: [0, 0.018, 0],
      },
    },
  ],
};

/**
 * The overhead swing. `IMPACT_T` is where the weapon connects, and the
 * simulation's windup is timed so damage lands on that key — everything before
 * it is anticipation the player can read, everything after is follow-through.
 */
export const IMPACT_T = 0.34;

/**
 * A compact two-handed baseball swing modelled on the supplied reference:
 * guard, load, a fast middle sweep through contact, a high follow-through, then
 * a controlled return. The hands are solved onto two points on the same handle
 * at every key rather than posed independently.
 *
 * This clip *overrides* rather than adds, so its numbers are absolute offsets
 * from rest and can be read as the pose itself.
 */
const ATTACK_HUMAN: Clip = {
  keys: [
    { t: 0, pose: { rot: { ...HUMAN_CARRY } }, ease: 'in' },
    {
      // A small take-back keeps the opening readable without spending the whole
      // attack in anticipation.
      t: 0.12,
      pose: {
        rot: {
          spine: [0.05, -0.2, 0],
          chest: [0.02, -0.09, 0],
          neck: [0, 0.12, 0],
          head: [-0.04, 0.15, 0],
          armR: [-0.791, -0.134, 0.319],
          foreR: [-1.015, 1.105, -1.674],
          weapon: [-1.283, -0.627, -0.479],
          armL: [-0.596, -0.596, 1.57],
          foreL: [0.815, 0.05, 0.116],
          legR: [0.18, 0, 0],
          shinR: [0.24, 0, 0],
          legL: [-0.12, 0, 0],
        },
        move: [0.02, 0, -0.05],
      },
      // Linear from here to the load key: the three keys below are spaced along
      // the ease-out curve, so the spacing already carries the deceleration.
      // Easing each sub-interval on top of that would double it and whip the
      // barrel out of the take-back.
      ease: 'linear',
    },
    // Take-back to load is the one interval in this clip that rotates a bone far
    // enough for euler blending to take the ugly path: the weapon's X channel
    // alone spans 176°, and lerping the three channels independently swept the
    // barrel straight through the character's head around t≈0.13.
    //
    // The three keys below subdivide that arc. Their numbers are quaternion
    // slerp samples of the take-back and load keys at u = 0.25, 0.5 and 0.75 —
    // the short arc by construction — placed at the `t` the original ease-out
    // put each u at, so the take-back keeps its snap. This is the intermediate
    // key ANIMATION.md prescribes for this case rather than blending in
    // quaternions; `tools/poses.ts` samples too coarsely to show the breach, so
    // if these are ever re-authored, measure the barrel against the head bone.
    {
      t: 0.136,
      pose: {
        rot: {
          spine: [0.05, -0.245, 0],
          chest: [0.02, -0.113, 0],
          neck: [0, 0.14, 0],
          head: [-0.04, 0.175, 0],
          armR: [-0.221, -0.038, 0.344],
          foreR: [-0.316, 0.728, -2.35],
          weapon: [-1.464, -0.721, -0.029],
          armL: [-0.326, -0.366, 1.688],
          foreL: [0.548, 0.012, 0.044],
          legR: [0.2, 0, 0],
          shinR: [0.265, 0, 0],
          legL: [-0.14, 0, 0],
        },
        move: [0.023, 0.003, -0.062],
      },
      ease: 'linear',
    },
    {
      t: 0.155,
      pose: {
        rot: {
          spine: [0.05, -0.29, 0],
          chest: [0.02, -0.135, 0],
          neck: [0, 0.16, 0],
          head: [-0.04, 0.2, 0],
          armR: [0.347, 0.055, 0.313],
          foreR: [-0.064, 0.221, -2.573],
          weapon: [-1.584, -0.868, 0.448],
          armL: [-0.1, -0.118, 1.734],
          foreL: [0.278, -0.005, -0.036],
          legR: [0.22, 0, 0],
          shinR: [0.29, 0, 0],
          legL: [-0.16, 0, 0],
        },
        move: [0.025, 0.005, -0.075],
      },
      ease: 'linear',
    },
    {
      t: 0.179,
      pose: {
        rot: {
          spine: [0.05, -0.335, 0],
          chest: [0.02, -0.158, 0],
          neck: [0, 0.18, 0],
          head: [-0.04, 0.225, 0],
          armR: [0.922, 0.118, 0.236],
          foreR: [0.077, -0.314, -2.669],
          weapon: [-1.585, -1.037, 1.01],
          armL: [0.115, 0.134, 1.724],
          foreL: [0.009, 0, -0.118],
          legR: [0.24, 0, 0],
          shinR: [0.315, 0, 0],
          legL: [-0.18, 0, 0],
        },
        move: [0.028, 0.008, -0.088],
      },
      ease: 'linear',
    },
    {
      // Load: hands at the rear shoulder, barrel laid back, weight on the rear
      // foot. The head stays on the target while the torso coils underneath it.
      t: IMPACT_T * 0.7,
      pose: {
        rot: {
          spine: [0.05, -0.38, 0],
          chest: [0.02, -0.18, 0],
          neck: [0, 0.2, 0],
          head: [-0.04, 0.25, 0],
          armR: [1.502, 0.128, 0.137],
          foreR: [0.206, -0.857, -2.698],
          // Euler-equivalent representation chosen to keep the interpolation
          // on the short arc from take-back through contact.
          weapon: [1.789, -1.97, -1.36],
          armL: [0.347, 0.377, 1.656],
          foreL: [-0.26, 0.026, -0.195],
          legR: [0.26, 0, 0],
          shinR: [0.34, 0, 0],
          legL: [-0.2, 0, 0],
        },
        move: [0.03, 0.01, -0.1],
      },
      ease: 'in',
    },
    {
      // Contact: the middle of the clip is deliberately the fastest interval.
      // The barrel is level across the target and both wrists remain stacked.
      t: IMPACT_T,
      pose: {
        rot: {
          spine: [0.1, 0.32, 0],
          chest: [0.04, 0.16, 0],
          neck: [0, -0.18, 0],
          head: [-0.04, -0.22, 0],
          armR: [-0.785, 0.324, -0.751],
          foreR: [0.262, -0.093, -0.679],
          weapon: [0.184, 0.158, -0.251],
          armL: [-0.401, 0.208, -0.948],
          foreL: [-1.332, -0.967, 1.178],
          legL: [-0.36, 0, 0],
          shinL: [0.2, 0, 0],
          legR: [0.28, 0, 0],
          shinR: [0.55, 0, 0],
        },
        move: [-0.02, -0.05, 0.18],
      },
      ease: 'out',
    },
    {
      // High follow-through: the wrists finish across the body and the barrel
      // rises behind the far shoulder instead of stopping dead at impact.
      t: IMPACT_T + 0.22,
      pose: {
        rot: {
          spine: [0.08, 0.58, 0],
          chest: [0.03, 0.24, 0],
          neck: [0, -0.24, 0],
          head: [-0.03, -0.3, 0],
          armR: [-0.562, 0.502, -1.452],
          foreR: [1.017, -0.046, -0.083],
          weapon: [0.858, 0.231, -1.207],
          armL: [1.466, -0.545, -0.602],
          foreL: [2.002, 1.233, 0.852],
          legL: [-0.24, 0, 0],
          legR: [0.18, 0, 0],
          shinR: [0.4, 0, 0],
        },
        move: [-0.03, -0.025, 0.07],
      },
      ease: 'inOut',
    },
    {
      // Settle all the way back into the same two-hand guard. Keeping the exact
      // carry angles here avoids an Euler wrap during the fade to locomotion.
      t: IMPACT_T + 0.46,
      pose: {
        rot: {
          ...HUMAN_CARRY,
        },
        move: [0, -0.005, 0.01],
      },
    },
    { t: 1, pose: { rot: { ...HUMAN_CARRY } } },
  ],
};

/** A raking claw swipe: coil, cross the body, recover. */
const ATTACK_CAT: Clip = {
  keys: [
    { t: 0, pose: {}, ease: 'in' },
    {
      // Rear up onto the back legs and cock the paw across the chest.
      t: IMPACT_T * 0.7,
      pose: {
        rot: {
          armR: [-2.1, 0, -0.75],
          foreR: [-0.7, 0, 0],
          armL: [-0.9, 0, 0.2],
          spine: [-0.34, -0.3, 0],
          neck: [-0.15, 0, 0],
          head: [-0.2, -0.24, 0],
          legL: [0.2, 0, 0],
          legR: [0.2, 0, 0],
          tail1: [-0.4, 0.34, 0],
          tail2: [-0.34, 0.4, 0],
          tail3: [-0.3, 0.44, 0],
        },
        move: [0, 0.09, -0.07],
      },
      ease: 'in',
    },
    {
      // Rake down and across, front paws driving through the target.
      t: IMPACT_T,
      pose: {
        rot: {
          armR: [-0.35, 0, 1.15],
          foreR: [-0.2, 0, 0],
          armL: [-0.5, 0, -0.3],
          foreL: [-0.3, 0, 0],
          spine: [0.24, 0.3, 0],
          neck: [0.12, 0, 0],
          head: [0.16, 0.22, 0],
          tail1: [-0.05, -0.36, 0],
          tail2: [-0.04, -0.42, 0],
          tail3: [-0.03, -0.46, 0],
        },
        move: [0, -0.02, 0.16],
      },
      ease: 'out',
    },
    {
      t: IMPACT_T + 0.22,
      pose: {
        rot: {
          armR: [0.1, 0, 0.4],
          armL: [-0.15, 0, 0],
          spine: [0.1, 0.14, 0],
        },
        move: [0, 0, 0.05],
      },
    },
    { t: 1, pose: {} },
  ],
};

/** Wand thrust: gather, point, hold the release, settle. */
const ATTACK_FAIRY: Clip = {
  keys: [
    { t: 0, pose: {}, ease: 'in' },
    {
      t: IMPACT_T * 0.68,
      pose: {
        rot: {
          armR: [-0.5, 0, -0.5],
          foreR: [-1.5, 0, 0],
          armL: [-0.2, 0, 0.3],
          spine: [-0.1, -0.3, 0],
          chest: [-0.08, -0.2, 0],
          head: [0.06, 0.2, 0],
        },
        move: [0, 0.03, -0.05],
      },
      ease: 'in',
    },
    {
      t: IMPACT_T,
      pose: {
        rot: {
          armR: [-1.5, 0, 0.1],
          foreR: [-0.1, 0, 0],
          armL: [-0.1, 0, 0.2],
          spine: [0.1, 0.22, 0],
          chest: [0.06, 0.16, 0],
          head: [-0.04, -0.12, 0],
        },
        move: [0, 0.01, 0.1],
      },
      ease: 'out',
    },
    {
      t: IMPACT_T + 0.26,
      pose: {
        rot: {
          armR: [-1.1, 0, 0.06],
          foreR: [-0.25, 0, 0],
          spine: [0.06, 0.12, 0],
        },
        move: [0, 0, 0.03],
      },
    },
    { t: 1, pose: {} },
  ],
};

/** Rear back, then throw the head forward with the breath. */
const ATTACK_DRAGON: Clip = {
  keys: [
    { t: 0, pose: {}, ease: 'in' },
    {
      t: IMPACT_T * 0.74,
      pose: {
        rot: {
          spine: [-0.3, 0, 0],
          chest: [-0.16, 0, 0],
          neck: [-0.2, 0, 0],
          head: [-0.34, 0, 0],
          armL: [-0.6, 0, 0.2],
          armR: [-0.6, 0, -0.2],
          foreL: [-0.7, 0, 0],
          foreR: [-0.7, 0, 0],
          legL: [0.12, 0, 0],
          legR: [0.12, 0, 0],
          tail1: [-0.16, 0, 0],
        },
        move: [0, 0.04, -0.1],
      },
      ease: 'in',
    },
    {
      t: IMPACT_T,
      pose: {
        rot: {
          spine: [0.26, 0, 0],
          chest: [0.14, 0, 0],
          neck: [0.18, 0, 0],
          head: [0.26, 0, 0],
          armL: [-0.3, 0, 0.34],
          armR: [-0.3, 0, -0.34],
          foreL: [-0.4, 0, 0],
          foreR: [-0.4, 0, 0],
          tail1: [0.14, 0, 0],
          tail2: [0.1, 0, 0],
        },
        move: [0, -0.02, 0.1],
      },
      ease: 'out',
    },
    {
      t: IMPACT_T + 0.3,
      pose: {
        rot: {
          spine: [0.16, 0, 0],
          neck: [0.1, 0, 0],
          head: [0.14, 0, 0],
          armL: [-0.2, 0, 0.2],
          armR: [-0.2, 0, -0.2],
        },
        move: [0, 0, 0.04],
      },
    },
    { t: 1, pose: {} },
  ],
};

/** One hammer blow. Raise, drive down, absorb. */
const WORK_ANY: Clip = {
  keys: [
    { t: 0, pose: {}, ease: 'out' },
    {
      t: 0.42,
      pose: {
        rot: {
          armR: [-2.2, 0, -0.3],
          foreR: [-0.7, 0, 0],
          armL: [-0.5, 0, 0.2],
          foreL: [-0.9, 0, 0],
          spine: [-0.1, -0.22, 0],
          head: [0.08, 0.14, 0],
        },
        move: [0, 0.015, 0],
      },
      ease: 'in',
    },
    {
      t: 0.62,
      pose: {
        rot: {
          armR: [-0.1, 0, 0.12],
          foreR: [-0.15, 0, 0],
          armL: [-0.55, 0, 0.24],
          foreL: [-1.1, 0, 0],
          spine: [0.26, 0.12, 0],
          chest: [0.12, 0.08, 0],
          head: [-0.12, -0.06, 0],
          legL: [-0.1, 0, 0],
          legR: [-0.1, 0, 0],
          shinL: [0.16, 0, 0],
          shinR: [0.16, 0, 0],
        },
        move: [0, -0.05, 0.03],
      },
      ease: 'out',
    },
    {
      t: 0.78,
      pose: {
        rot: {
          armR: [-0.4, 0, 0.1],
          foreR: [-0.4, 0, 0],
          armL: [-0.4, 0, 0.2],
          foreL: [-0.8, 0, 0],
          spine: [0.14, 0.06, 0],
        },
        move: [0, -0.02, 0.01],
      },
    },
    { t: 1, pose: {} },
  ],
};

/** Crouched, rummaging. Loops for as long as the search runs. */
const SEARCH_ANY: Clip = {
  loop: true,
  keys: [
    {
      t: 0,
      pose: {
        rot: {
          spine: [0.42, 0.1, 0],
          chest: [0.16, 0.06, 0],
          head: [-0.3, 0, 0],
          armL: [-0.95, 0, 0.14],
          foreL: [-0.85, 0, 0],
          armR: [-1.15, 0, -0.14],
          foreR: [-0.6, 0, 0],
          legL: [-0.3, 0, 0],
          legR: [-0.24, 0, 0],
          shinL: [0.5, 0, 0],
          shinR: [0.44, 0, 0],
        },
        move: [0, -0.14, 0.03],
      },
    },
    {
      t: 0.5,
      pose: {
        rot: {
          spine: [0.46, -0.1, 0],
          chest: [0.18, -0.06, 0],
          head: [-0.32, 0, 0],
          armL: [-1.15, 0, 0.14],
          foreL: [-0.6, 0, 0],
          armR: [-0.95, 0, -0.14],
          foreR: [-0.85, 0, 0],
          legL: [-0.24, 0, 0],
          legR: [-0.3, 0, 0],
          shinL: [0.44, 0, 0],
          shinR: [0.5, 0, 0],
        },
        move: [0, -0.15, 0.03],
      },
    },
  ],
};

/** A flinch, held at full strength and faded by the caller. */
const HURT_ANY: Clip = {
  keys: [
    {
      t: 0,
      pose: {
        rot: {
          spine: [-0.3, 0, 0.12],
          chest: [-0.16, 0, 0.08],
          head: [-0.24, 0, 0.14],
          armL: [-0.3, 0, 0.3],
          armR: [-0.3, 0, -0.3],
          foreL: [-0.5, 0, 0],
          foreR: [-0.5, 0, 0],
          legL: [0.1, 0, 0],
          legR: [0.1, 0, 0],
          shinL: [0.2, 0, 0],
          shinR: [0.2, 0, 0],
        },
        move: [0, -0.05, -0.18],
      },
    },
  ],
};

/** Buckle, then fall. Driven once, forward, and held on the last key. */
const DIE_ANY: Clip = {
  keys: [
    { t: 0, pose: {}, ease: 'out' },
    {
      t: 0.3,
      pose: {
        rot: {
          spine: [0.5, 0, 0.2],
          chest: [0.2, 0, 0.1],
          head: [-0.4, 0, 0.2],
          armL: [-0.7, 0, 0.4],
          armR: [-0.7, 0, -0.4],
          legL: [-0.4, 0, 0],
          legR: [-0.2, 0, 0],
          shinL: [0.9, 0, 0],
          shinR: [0.6, 0, 0],
        },
        move: [0, -0.3, -0.05],
      },
      ease: 'in',
    },
    {
      t: 1,
      pose: {
        rot: {
          spine: [1.15, 0, 0.5],
          chest: [0.3, 0, 0.2],
          head: [-0.5, 0, 0.4],
          armL: [-1.2, 0, 0.7],
          armR: [-1.0, 0, -0.7],
          legL: [-0.9, 0, 0],
          legR: [-0.6, 0, 0],
          shinL: [1.4, 0, 0],
          shinR: [1.1, 0, 0],
          tail1: [0.3, 0.2, 0],
          tail2: [0.25, 0.25, 0],
          tail3: [0.2, 0.3, 0],
        },
        move: [0, -0.62, -0.34],
      },
    },
  ],
};

/**
 * The zombie's hunch is carried in the keys of its idle and walk rather than
 * bolted on afterwards, so it survives being blended with everything else.
 */
const ZOMBIE_POSTURE = {
  spine: [0.3, 0, 0],
  chest: [0.08, 0, 0],
  neck: [-0.12, 0, 0],
  head: [-0.24, 0, 0],
  armL: [-1.24, 0, 0.16],
  armR: [-1.24, 0, -0.16],
  foreL: [-0.32, 0, 0],
  foreR: [-0.32, 0, 0],
} as const;

const IDLE_ZOMBIE: Clip = {
  loop: true,
  keys: [
    {
      t: 0,
      pose: {
        rot: { ...ZOMBIE_POSTURE, spine: [0.3, 0.06, 0], armL: [-1.18, 0, 0.2] },
        move: [0.01, -0.01, 0],
      },
    },
    {
      t: 0.5,
      pose: {
        rot: { ...ZOMBIE_POSTURE, spine: [0.34, -0.06, 0], armR: [-1.18, 0, -0.2] },
        move: [-0.01, 0.005, 0],
      },
    },
  ],
};

/** A shamble: stiff knees, uneven weight, one leg dragging behind the other. */
const WALK_ZOMBIE: Clip = {
  loop: true,
  keys: [
    {
      t: 0,
      pose: {
        rot: {
          ...ZOMBIE_POSTURE,
          legL: [-0.4, 0, 0],
          shinL: [0.06, 0, 0],
          legR: [0.3, 0, 0],
          shinR: [0.3, 0, 0],
          spine: [0.34, 0.06, 0.06],
        },
        move: [0.015, -0.02, 0],
      },
    },
    {
      t: 0.25,
      pose: {
        rot: {
          ...ZOMBIE_POSTURE,
          legL: [-0.05, 0, 0],
          shinL: [0.04, 0, 0],
          legR: [-0.1, 0, 0],
          shinR: [0.5, 0, 0],
          spine: [0.28, 0, 0.03],
        },
        move: [0.01, 0.01, 0],
      },
    },
    {
      t: 0.5,
      pose: {
        rot: {
          ...ZOMBIE_POSTURE,
          legL: [0.34, 0, 0],
          shinL: [0.24, 0, 0],
          legR: [-0.36, 0, 0],
          shinR: [0.08, 0, 0],
          spine: [0.36, -0.06, -0.06],
        },
        move: [-0.015, -0.025, 0],
      },
    },
    {
      t: 0.75,
      pose: {
        rot: {
          ...ZOMBIE_POSTURE,
          legL: [-0.12, 0, 0],
          shinL: [0.62, 0, 0],
          legR: [-0.02, 0, 0],
          shinR: [0.05, 0, 0],
          spine: [0.3, 0, -0.03],
        },
        move: [-0.01, 0.008, 0],
      },
    },
  ],
};

/** Rear up off the hunch, then throw the whole body forward onto the bite. */
const ATTACK_ZOMBIE: Clip = {
  keys: [
    { t: 0, pose: {}, ease: 'in' },
    {
      t: IMPACT_T * 0.78,
      pose: {
        rot: {
          spine: [-0.24, 0, 0],
          chest: [-0.12, 0, 0],
          head: [0.18, 0, 0],
          armL: [-0.34, 0, 0.24],
          armR: [-0.34, 0, -0.24],
          foreL: [-0.2, 0, 0],
          foreR: [-0.2, 0, 0],
          legL: [0.14, 0, 0],
          legR: [0.14, 0, 0],
        },
        move: [0, 0.02, -0.1],
      },
      ease: 'in',
    },
    {
      t: IMPACT_T,
      pose: {
        rot: {
          spine: [0.34, 0, 0],
          chest: [0.14, 0, 0],
          neck: [0.16, 0, 0],
          head: [0.22, 0, 0],
          armL: [-0.42, 0, 0.34],
          armR: [-0.42, 0, -0.34],
          foreL: [-0.5, 0, 0],
          foreR: [-0.5, 0, 0],
          legL: [-0.2, 0, 0],
        },
        move: [0, -0.04, 0.26],
      },
      ease: 'out',
    },
    {
      t: IMPACT_T + 0.26,
      pose: {
        rot: {
          spine: [0.2, 0, 0],
          head: [0.1, 0, 0],
          armL: [-0.2, 0, 0.2],
          armR: [-0.2, 0, -0.2],
        },
        move: [0, -0.01, 0.1],
      },
    },
    { t: 1, pose: {} },
  ],
};

const LIBRARY: Library = {
  idle: {
    human: IDLE_BIPED,
    fairy: IDLE_FAIRY,
    cat: IDLE_CAT,
    dragon: IDLE_DRAGON,
    zombie: IDLE_ZOMBIE,
  },
  walk: {
    human: WALK_BIPED,
    fairy: WALK_FAIRY,
    cat: WALK_CAT,
    dragon: WALK_DRAGON,
    zombie: WALK_ZOMBIE,
  },
  attack: {
    human: ATTACK_HUMAN,
    cat: ATTACK_CAT,
    fairy: ATTACK_FAIRY,
    dragon: ATTACK_DRAGON,
    zombie: ATTACK_ZOMBIE,
  },
  work: { any: WORK_ANY },
  search: { any: SEARCH_ANY },
  hurt: { any: HURT_ANY },
  die: { any: DIE_ANY },
};

const EMPTY: Clip = { keys: [] };

/** The clip for this body, falling back to the shared one, then to nothing. */
export function clipFor(body: BodyKey, name: ClipName): Clip {
  const entry = LIBRARY[name];
  return entry[body] ?? entry.any ?? EMPTY;
}
