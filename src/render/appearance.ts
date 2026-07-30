import type { Rng } from '../core/rng';

export type HairStyle = 'bald' | 'short' | 'long' | 'ponytail' | 'bun' | 'mohawk' | 'curly';
export type Accessory = 'none' | 'cap' | 'glasses' | 'headband' | 'backpack' | 'scarf';

export interface Appearance {
  name: string;
  skin: string;
  hair: HairStyle;
  hairColor: string;
  eyes: string;
  shirt: string;
  pants: string;
  shoes: string;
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

export const HAIR_COLORS = [
  '#1b1512', '#3b2a1d', '#6b4423', '#a9713a', '#d9a441',
  '#f0e0c0', '#b3b3b3', '#e8547c', '#5fa8e8', '#7ad67a',
];

export const EYE_COLORS = ['#3b2a1d', '#4a7fb5', '#4f8f5a', '#7a5aa8', '#9a9a9a'];

export const CLOTHING_COLORS = [
  '#c94f4f', '#e08a3c', '#e3c04a', '#6fbf5f', '#4aa39a',
  '#4a7fb5', '#7a5aa8', '#d16fa8', '#e6e6e6', '#8a8f96',
  '#4a4f57', '#2c3238',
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
    name: 'Wren',
    skin: SKIN_TONES[1]!,
    hair: 'ponytail',
    hairColor: HAIR_COLORS[2]!,
    eyes: EYE_COLORS[1]!,
    shirt: CLOTHING_COLORS[3]!,
    pants: CLOTHING_COLORS[10]!,
    shoes: '#3a3128',
    accessory: 'none',
    accessoryColor: CLOTHING_COLORS[0]!,
    height: 1,
    build: 1,
  };
}

export function randomAppearance(rng: Rng, name: string): Appearance {
  return {
    name,
    skin: rng.pick(SKIN_TONES),
    hair: rng.pick(HAIR_STYLES).id,
    hairColor: rng.pick(HAIR_COLORS),
    eyes: rng.pick(EYE_COLORS),
    shirt: rng.pick(CLOTHING_COLORS),
    pants: rng.pick(CLOTHING_COLORS),
    shoes: '#3a3128',
    accessory: rng.pick(ACCESSORIES).id,
    accessoryColor: rng.pick(CLOTHING_COLORS),
    height: rng.range(0.86, 1.14),
    build: rng.range(0.86, 1.2),
  };
}
