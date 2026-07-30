import * as THREE from 'three';
import type { LocationId } from '../content/locations';

/**
 * All colour lives here. The renderer asks for a palette and a sky sample and
 * never hard-codes a hex, so re-tinting a location — or the whole world as the
 * apocalypse wears on — is a data edit.
 */

export interface GroundPalette {
  /** Two greens; noise picks between them so no two patches match. */
  grassA: string;
  grassB: string;
  /** Straw, blotched over the greens where the ground has gone over. */
  dryGrass: string;
  /** Worn ground next to roads and doorways. */
  dirt: string;
  /** Exposed on steep slopes. */
  rock: string;
  /** River bank. */
  sand: string;
  road: string;
  roadLine: string;
  /** Building interiors. */
  floor: string;
  waterBed: string;
}

export interface FloraPalette {
  canopy: string[];
  canopyDead: string;
  trunk: string;
  trunkPale: string;
  bladeLow: string;
  bladeHigh: string;
  flower: string[];
  rock: string;
}

export interface BuildPalette {
  wall: string[];
  trim: string;
  roof: string[];
  roofRidge: string;
  stone: string;
  timber: string;
  metal: string;
  glass: string;
}

export interface LocationPalette {
  ground: GroundPalette;
  flora: FloraPalette;
  build: BuildPalette;
  /** 0..1 how heavily the generator leans on rubble and dead trees. */
  decay: number;
}

const VILLAGE: LocationPalette = {
  ground: {
    grassA: '#3d6330',
    grassB: '#7d9448',
    dryGrass: '#9a9155',
    dirt: '#6d5c42',
    rock: '#8a8477',
    sand: '#9c9268',
    road: '#4a4a48',
    roadLine: '#9a8f5e',
    floor: '#6b5c4a',
    waterBed: '#3b4a44',
  },
  flora: {
    canopy: ['#3f7a41', '#4c8a45', '#356b3c', '#5b8f4a', '#2f6238'],
    canopyDead: '#6a5c44',
    trunk: '#5b4229',
    trunkPale: '#9c9280',
    // Blades sit *above* the ground colour. Tinting them darker than the
    // terrain turns a meadow into pen scribble.
    bladeLow: '#5f8a44',
    bladeHigh: '#9cbc63',
    flower: ['#e8d36a', '#dc7f9a', '#c9d7e8', '#e0a24f'],
    rock: '#7d7b72',
  },
  build: {
    wall: ['#b9a98c', '#a68f74', '#c6b79b', '#8d7f6b', '#9e7f6a'],
    trim: '#e2dcd0',
    roof: ['#7a4a3c', '#5f4438', '#6b5a4a', '#8a5a45'],
    roofRidge: '#4d382e',
    stone: '#8b8578',
    timber: '#6f5637',
    metal: '#6b6f73',
    glass: '#2c3a44',
  },
  decay: 0.35,
};

const FOREST: LocationPalette = {
  ...VILLAGE,
  ground: {
    ...VILLAGE.ground,
    grassA: '#33582c',
    grassB: '#618240',
    dryGrass: '#7f8a4e',
    dirt: '#5a4a34',
    rock: '#78746a',
  },
  flora: {
    ...VILLAGE.flora,
    canopy: ['#2f6238', '#356b3c', '#28563a', '#3f7a41', '#224d33'],
  },
  decay: 0.2,
};

const CITY: LocationPalette = {
  ...VILLAGE,
  ground: {
    ...VILLAGE.ground,
    grassA: '#4c5c36',
    grassB: '#727d4a',
    dryGrass: '#93916a',
    dirt: '#6a6250',
    road: '#43443f',
  },
  build: {
    ...VILLAGE.build,
    wall: ['#9a9187', '#867f78', '#a89b8a', '#736d67', '#8e7a6c'],
    roof: ['#4a4a4d', '#5a4a42', '#3f4247', '#6b5a4a'],
  },
  decay: 0.6,
};

const PALETTES: Record<LocationId, LocationPalette> = {
  village: VILLAGE,
  forest: FOREST,
  city: CITY,
};

export function paletteFor(id: LocationId): LocationPalette {
  return PALETTES[id] ?? VILLAGE;
}

// ------------------------------------------------------------------------ sky

export interface SkyStop {
  /** Position in the day cycle, 0..1, matching `state.dayProgress`. */
  t: number;
  zenith: string;
  horizon: string;
  /** Glow biased toward the sun's azimuth. */
  glow: string;
  /** Colour of the directional light. */
  sun: string;
  sunIntensity: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  /** Drives lamps, stars, and how far you can see. */
  darkness: number;
  exposure: number;
  cloud: string;
  cloudOpacity: number;
}

/**
 * Keyframes around the cycle. `t` wraps, so the last stop must match the first
 * or dawn will pop. Night starts at 0.6 (`NIGHT_START`); everything before that
 * is daylight, and the first sliver of each day is the sun coming up.
 */
const SKY_STOPS: SkyStop[] = [
  {
    t: 0,
    zenith: '#1b2740',
    horizon: '#54506a',
    glow: '#8a6a72',
    sun: '#9fb0d8',
    sunIntensity: 0.5,
    hemiSky: '#4b5a78',
    hemiGround: '#232a2c',
    hemiIntensity: 0.45,
    darkness: 0.55,
    exposure: 0.95,
    cloud: '#6d6a80',
    cloudOpacity: 0.5,
  },
  {
    t: 0.07,
    zenith: '#3f6390',
    horizon: '#e0a06a',
    glow: '#ffc07a',
    sun: '#ffbb7a',
    sunIntensity: 1.15,
    hemiSky: '#a8bcd8',
    hemiGround: '#3a3a30',
    hemiIntensity: 0.7,
    darkness: 0.24,
    exposure: 1.02,
    cloud: '#f0b98e',
    cloudOpacity: 0.55,
  },
  {
    t: 0.18,
    zenith: '#4d84c4',
    horizon: '#a3c6e6',
    glow: '#ffe9c4',
    sun: '#fff0d4',
    sunIntensity: 1.75,
    hemiSky: '#cfe3ff',
    hemiGround: '#3c4634',
    hemiIntensity: 0.85,
    darkness: 0.07,
    exposure: 1.06,
    cloud: '#ffffff',
    cloudOpacity: 0.42,
  },
  {
    t: 0.35,
    zenith: '#3f80cc',
    horizon: '#8fbbe0',
    glow: '#fff6e0',
    sun: '#fff6e2',
    sunIntensity: 2.0,
    hemiSky: '#d6e8ff',
    hemiGround: '#414c36',
    hemiIntensity: 0.9,
    darkness: 0.04,
    exposure: 1.08,
    cloud: '#ffffff',
    cloudOpacity: 0.35,
  },
  {
    t: 0.52,
    zenith: '#4a83c0',
    horizon: '#c2cfd8',
    glow: '#ffe6b4',
    sun: '#ffe9c0',
    sunIntensity: 1.8,
    hemiSky: '#cfe0f4',
    hemiGround: '#43492f',
    hemiIntensity: 0.82,
    darkness: 0.1,
    exposure: 1.06,
    cloud: '#f6ecdc',
    cloudOpacity: 0.4,
  },
  {
    t: 0.62,
    zenith: '#3a5a86',
    horizon: '#e0824e',
    glow: '#ff9f5e',
    sun: '#ff9a5c',
    sunIntensity: 1.4,
    hemiSky: '#b98f8a',
    hemiGround: '#3a3226',
    hemiIntensity: 0.6,
    darkness: 0.3,
    exposure: 1.02,
    cloud: '#e08a5e',
    cloudOpacity: 0.6,
  },
  {
    t: 0.7,
    zenith: '#22304e',
    horizon: '#7a5468',
    glow: '#b06a62',
    sun: '#b58aa0',
    sunIntensity: 0.75,
    hemiSky: '#5d6785',
    hemiGround: '#22262a',
    hemiIntensity: 0.45,
    darkness: 0.52,
    exposure: 0.98,
    cloud: '#7a5f6d',
    cloudOpacity: 0.55,
  },
  {
    t: 0.84,
    zenith: '#080d1c',
    horizon: '#1c2a44',
    glow: '#2b3d5e',
    sun: '#8aa6dc',
    sunIntensity: 0.34,
    hemiSky: '#2b3752',
    hemiGround: '#12161c',
    hemiIntensity: 0.3,
    darkness: 0.86,
    exposure: 0.9,
    cloud: '#39405c',
    cloudOpacity: 0.5,
  },
  {
    t: 1,
    zenith: '#1b2740',
    horizon: '#54506a',
    glow: '#8a6a72',
    sun: '#9fb0d8',
    sunIntensity: 0.5,
    hemiSky: '#4b5a78',
    hemiGround: '#232a2c',
    hemiIntensity: 0.45,
    darkness: 0.55,
    exposure: 0.95,
    cloud: '#6d6a80',
    cloudOpacity: 0.5,
  },
];

/** The world as it goes wrong: ash haze, sour light, dead greens. */
const ASH = new THREE.Color('#8a7a63');

export interface SkySample {
  zenith: THREE.Color;
  horizon: THREE.Color;
  glow: THREE.Color;
  sun: THREE.Color;
  sunIntensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  darkness: number;
  exposure: number;
  cloud: THREE.Color;
  cloudOpacity: number;
}

const scratch = new THREE.Color();

function mixHex(a: string, b: string, k: number, ash: number, out: THREE.Color): THREE.Color {
  out.set(a).lerp(scratch.set(b), k);
  if (ash > 0) out.lerp(ASH, ash * 0.35);
  return out;
}

/**
 * Samples the cycle. `ash` is 0..1 and pushes every colour toward a dusty
 * ochre — the visual tell that you have been at this for several nights.
 */
export function sampleSky(t: number, ash: number, into?: SkySample): SkySample {
  const time = ((t % 1) + 1) % 1;
  let i = 0;
  while (i < SKY_STOPS.length - 2 && SKY_STOPS[i + 1]!.t <= time) i++;
  const a = SKY_STOPS[i]!;
  const b = SKY_STOPS[i + 1]!;
  const span = b.t - a.t;
  const k = span <= 0 ? 0 : (time - a.t) / span;

  const out: SkySample = into ?? {
    zenith: new THREE.Color(),
    horizon: new THREE.Color(),
    glow: new THREE.Color(),
    sun: new THREE.Color(),
    sunIntensity: 0,
    hemiSky: new THREE.Color(),
    hemiGround: new THREE.Color(),
    hemiIntensity: 0,
    darkness: 0,
    exposure: 1,
    cloud: new THREE.Color(),
    cloudOpacity: 0,
  };

  mixHex(a.zenith, b.zenith, k, ash, out.zenith);
  mixHex(a.horizon, b.horizon, k, ash, out.horizon);
  mixHex(a.glow, b.glow, k, ash, out.glow);
  mixHex(a.sun, b.sun, k, ash, out.sun);
  mixHex(a.hemiSky, b.hemiSky, k, ash, out.hemiSky);
  mixHex(a.hemiGround, b.hemiGround, k, ash, out.hemiGround);
  mixHex(a.cloud, b.cloud, k, ash, out.cloud);

  out.sunIntensity = lerp(a.sunIntensity, b.sunIntensity, k) * (1 - ash * 0.25);
  out.hemiIntensity = lerp(a.hemiIntensity, b.hemiIntensity, k);
  out.darkness = lerp(a.darkness, b.darkness, k);
  out.exposure = lerp(a.exposure, b.exposure, k);
  out.cloudOpacity = Math.min(1, lerp(a.cloudOpacity, b.cloudOpacity, k) + ash * 0.3);
  return out;
}

function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}

/** Nudge a hex lighter (positive) or darker (negative), for trim and shading. */
export function shade(hex: string, amount: number): string {
  const c = new THREE.Color(hex);
  const target = amount >= 0 ? 1 : 0;
  const k = Math.abs(amount);
  c.r += (target - c.r) * k;
  c.g += (target - c.g) * k;
  c.b += (target - c.b) * k;
  return `#${c.getHexString()}`;
}
