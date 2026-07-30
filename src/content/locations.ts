export type LocationId = 'village' | 'city' | 'forest';

export interface Location {
  id: LocationId;
  name: string;
  blurb: string;
  playable: boolean;
  /** Number of buildings to scatter across the map. */
  buildings: number;
  /** Rough building footprint in tiles. */
  buildingMin: number;
  buildingMax: number;
  /** 0..1 chance a non-building tile becomes a tree. */
  treeDensity: number;
  /** Survivors scattered in the world at start. */
  survivors: number;
  /** Multiplier on how much loot each search yields. */
  lootRichness: number;
}

export const LOCATIONS: Location[] = [
  {
    id: 'village',
    name: 'Village',
    blurb: 'Few houses, wide sightlines, thin loot. The forgiving start.',
    playable: true,
    buildings: 14,
    buildingMin: 4,
    buildingMax: 7,
    treeDensity: 0.05,
    survivors: 7,
    lootRichness: 1,
  },
  {
    id: 'city',
    name: 'City',
    blurb: 'Dense loot, blind corners, many mouths to feed. (Not in this build.)',
    playable: false,
    buildings: 34,
    buildingMin: 5,
    buildingMax: 11,
    treeDensity: 0.01,
    survivors: 14,
    lootRichness: 1.6,
  },
  {
    id: 'forest',
    name: 'Forest',
    blurb: 'Almost no buildings. You forage instead of loot. (Not in this build.)',
    playable: false,
    buildings: 5,
    buildingMin: 3,
    buildingMax: 5,
    treeDensity: 0.34,
    survivors: 4,
    lootRichness: 0.6,
  },
];

export function getLocation(id: LocationId): Location {
  const loc = LOCATIONS.find((l) => l.id === id);
  if (!loc) throw new Error(`unknown location: ${id}`);
  return loc;
}
