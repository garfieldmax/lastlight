import type { BodyKind } from '../content/modes';
import type { Rng } from '../core/rng';

export type HairStyle = 'bald' | 'short' | 'long' | 'ponytail' | 'bun' | 'mohawk' | 'curly';
export type Accessory = 'none' | 'cap' | 'glasses' | 'headband' | 'backpack' | 'scarf';
export type Pattern = 'solid' | 'tabby' | 'patches' | 'tuxedo' | 'spots';
export type WingStyle = 'butterfly' | 'feather' | 'bat' | 'dragonfly';

export interface Appearance {
  kind: BodyKind;
  name: string;
  /** Skin, fur or scales depending on `kind`. */
  skin: string;
  hair: HairStyle;
  /** Hair colour for people and fairies; marking colour for cats and dragons. */
  hairColor: string;
  eyes: string;
  /** Top for people, dress for fairies, collar for cats, belly for dragons. */
  shirt: string;
  pants: string;
  shoes: string;
  pattern: Pattern;
  wings: WingStyle;
  wingColor: string;
  accessory: Accessory;
  accessoryColor: string;
  /** 0.82 – 1.18, multiplies vertical size. */
  height: number;
  /** 0.82 – 1.25, multiplies width and depth. */
  build: number;
}

export const SKIN_TONES = [
  '#f6d7bd', '#e8bd97', '#d29b6f', '#b87a4e',
  '#8d5524', '#5c3517', '#c68d6e', '#f2c6a0',
];

/** Fur and scale colours: the same swatch grid, but allowed to be silly. */
export const CREATURE_COLORS = [
  '#e8b96f', '#d98b4a', '#a9713a', '#5c4632', '#2e2a28',
  '#f2efe6', '#b9c2cc', '#7fc8a0', '#6fb0d0', '#a98fd0',
  '#e88fb0', '#f0d46f',
];

export const HAIR_COLORS = [
  '#1b1512', '#3b2a1d', '#6b4423', '#a9713a', '#d9a441',
  '#f0e0c0', '#b3b3b3', '#e8547c', '#5fa8e8', '#7ad67a',
];

export const EYE_COLORS = ['#3b2a1d', '#4a7fb5', '#4f8f5a', '#7a5aa8', '#9a9a9a', '#d4a017'];

export const CLOTHING_COLORS = [
  '#c94f4f', '#e08a3c', '#e3c04a', '#6fbf5f', '#4aa39a',
  '#4a7fb5', '#7a5aa8', '#d16fa8', '#e6e6e6', '#8a8f96',
  '#4a4f57', '#2c3238',
];

export const WING_COLORS = [
  '#dff2ff', '#bfe8ff', '#ffd9ec', '#e6d9ff', '#d9ffe6',
  '#fff2c4', '#c8b48f', '#8a8f96', '#4a4f57', '#2c3238',
];

export const HAIR_STYLES: { id: HairStyle; label: string }[] = [
  { id: 'short', label: 'Short' },
  { id: 'long', label: 'Long' },
  { id: 'ponytail', label: 'Ponytail' },
  { id: 'bun', label: 'Bun' },
  { id: 'curly', label: 'Curly' },
  { id: 'mohawk', label: 'Mohawk' },
  { id: 'bald', label: 'Bald' },
];

export const PATTERNS: { id: Pattern; label: string }[] = [
  { id: 'solid', label: 'Solid' },
  { id: 'tabby', label: 'Stripes' },
  { id: 'patches', label: 'Patches' },
  { id: 'tuxedo', label: 'Tuxedo' },
  { id: 'spots', label: 'Spots' },
];

export const WING_STYLES: { id: WingStyle; label: string }[] = [
  { id: 'butterfly', label: 'Butterfly' },
  { id: 'feather', label: 'Feathered' },
  { id: 'bat', label: 'Bat' },
  { id: 'dragonfly', label: 'Dragonfly' },
];

export const ACCESSORIES: { id: Accessory; label: string }[] = [
  { id: 'none', label: 'None' },
  { id: 'cap', label: 'Cap' },
  { id: 'glasses', label: 'Glasses' },
  { id: 'headband', label: 'Headband' },
  { id: 'backpack', label: 'Backpack' },
  { id: 'scarf', label: 'Scarf' },
];

export function defaultAppearance(): Appearance {
  return {
    kind: 'human',
    name: 'Wren',
    skin: SKIN_TONES[1]!,
    hair: 'ponytail',
    hairColor: HAIR_COLORS[2]!,
    eyes: EYE_COLORS[1]!,
    shirt: CLOTHING_COLORS[3]!,
    pants: CLOTHING_COLORS[10]!,
    shoes: '#3a3128',
    pattern: 'solid',
    wings: 'butterfly',
    wingColor: WING_COLORS[1]!,
    accessory: 'none',
    accessoryColor: CLOTHING_COLORS[0]!,
    height: 1,
    build: 1,
  };
}

/**
 * Switching body kind keeps everything that still makes sense and only swaps
 * the colours that would look wrong — human skin on a cat, say.
 */
export function adaptToKind(a: Appearance, kind: BodyKind): Appearance {
  if (a.kind === kind) return a;
  const wasHumanish = a.kind === 'human' || a.kind === 'fairy';
  const isHumanish = kind === 'human' || kind === 'fairy';
  const next = { ...a, kind };
  if (wasHumanish !== isHumanish) {
    next.skin = isHumanish ? SKIN_TONES[1]! : CREATURE_COLORS[0]!;
  }
  if (kind === 'cat' && a.pattern === 'spots') next.pattern = 'tabby';
  if (kind === 'dragon' && (a.pattern === 'tuxedo' || a.pattern === 'tabby')) next.pattern = 'spots';
  return next;
}

export function randomAppearance(rng: Rng, name: string, kind: BodyKind = 'human'): Appearance {
  const humanish = kind === 'human' || kind === 'fairy';
  return {
    kind,
    name,
    skin: humanish ? rng.pick(SKIN_TONES) : rng.pick(CREATURE_COLORS),
    hair: rng.pick(HAIR_STYLES).id,
    hairColor: rng.pick(HAIR_COLORS),
    eyes: rng.pick(EYE_COLORS),
    shirt: rng.pick(CLOTHING_COLORS),
    pants: rng.pick(CLOTHING_COLORS),
    shoes: '#3a3128',
    pattern: rng.pick(PATTERNS).id,
    wings: rng.pick(WING_STYLES).id,
    wingColor: rng.pick(WING_COLORS),
    accessory: rng.pick(ACCESSORIES).id,
    accessoryColor: rng.pick(CLOTHING_COLORS),
    height: rng.range(0.86, 1.14),
    build: rng.range(0.86, 1.2),
  };
}
