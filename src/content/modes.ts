// All three top-level modes are declared here as data so the rest of the game
// never hard-codes "zombie". Only `survival` is playable in this prototype;
// the others exist so the shape of the content is fixed early.

export type ModeId = 'mammal' | 'magical' | 'survival';

export interface Species {
  id: string;
  name: string;
  blurb: string;
  /** Multipliers applied to the player. 1 = baseline. */
  speed: number;
  carry: number;
  /** Melee damage multiplier. */
  might: number;
  color: string;
}

export interface ThreatKind {
  id: string;
  name: string;
  blurb: string;
  hp: number;
  speed: number;
  damage: number;
  /** Distance in tiles at which it notices the player. */
  aggroTiles: number;
  /** Relative share of each wave. */
  weight: number;
  /** Prefers hitting the base over chasing the player. */
  siege: boolean;
  color: string;
}

export interface Mode {
  id: ModeId;
  name: string;
  blurb: string;
  playable: boolean;
  species: Species[];
  threats: ThreatKind[];
}

export const MODES: Mode[] = [
  {
    id: 'survival',
    name: 'Survival — Apocalypse',
    blurb: 'Ten minutes of quiet. Then it starts. Loot, rescue, fortify, hold.',
    playable: true,
    species: [
      { id: 'human', name: 'Human', blurb: 'Balanced. Nothing special, everything adequate.', speed: 1, carry: 1, might: 1, color: '#e8c39e' },
      { id: 'runner', name: 'Runner', blurb: 'Fast and light. Great scavenger, poor fighter.', speed: 1.35, carry: 0.7, might: 0.7, color: '#9fe8c3' },
      { id: 'hauler', name: 'Hauler', blurb: 'Slow, strong, huge backpack.', speed: 0.8, carry: 1.8, might: 1.3, color: '#e89f9f' },
    ],
    threats: [
      { id: 'zombie', name: 'Zombie', blurb: 'Slow, tough, arrives in crowds.', hp: 30, speed: 42, damage: 9, aggroTiles: 7, weight: 3, siege: false, color: '#7fa05a' },
      { id: 'parasite', name: 'Parasite', blurb: 'Fast and fragile. Hunts survivors, not walls.', hp: 14, speed: 96, damage: 6, aggroTiles: 12, weight: 2, siege: false, color: '#c76fd0' },
      { id: 'robot', name: 'Robot', blurb: 'Ignores you. Walks straight at the walls.', hp: 55, speed: 52, damage: 16, aggroTiles: 4, weight: 1, siege: true, color: '#8fb6d6' },
    ],
  },
  {
    id: 'mammal',
    name: 'Mammal',
    blurb: 'Ordinary animals, ordinary people. No apocalypse. (Not in this build.)',
    playable: false,
    species: [
      { id: 'person', name: 'Person', blurb: 'A person.', speed: 1, carry: 1, might: 1, color: '#e8c39e' },
      { id: 'wolf', name: 'Wolf', blurb: 'Fast, cannot carry much.', speed: 1.4, carry: 0.4, might: 1.2, color: '#9aa3ad' },
      { id: 'bear', name: 'Bear', blurb: 'Slow and enormous.', speed: 0.75, carry: 2, might: 1.8, color: '#8a6a4f' },
    ],
    threats: [],
  },
  {
    id: 'magical',
    name: 'Magical',
    blurb: 'Mermaids and fairies. Different rules entirely. (Not in this build.)',
    playable: false,
    species: [
      { id: 'mermaid', name: 'Mermaid', blurb: 'Moves freely through water.', speed: 1.1, carry: 0.9, might: 1, color: '#6fd0c7' },
      { id: 'fairy', name: 'Fairy', blurb: 'Flies over everything, carries almost nothing.', speed: 1.6, carry: 0.3, might: 0.5, color: '#f0d46f' },
    ],
    threats: [],
  },
];

export function getMode(id: ModeId): Mode {
  const mode = MODES.find((m) => m.id === id);
  if (!mode) throw new Error(`unknown mode: ${id}`);
  return mode;
}
