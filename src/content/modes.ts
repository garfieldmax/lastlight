// All three top-level modes are declared here as data so the rest of the game
// never hard-codes "zombie". Only `survival` is playable in this prototype;
// the others exist so the shape of the content is fixed early.

export type ModeId = 'mammal' | 'magical' | 'survival';

/** Which model the character creator builds. Drives the whole look. */
export type BodyKind = 'human' | 'cat' | 'fairy' | 'dragon';

export interface Species {
  id: string;
  name: string;
  blurb: string;
  kind: BodyKind;
  /** Multipliers applied to the player. 1 = baseline. */
  speed: number;
  carry: number;
  /** Melee damage multiplier. */
  might: number;
  /** Flyers cross trees and water; only building walls stop them. */
  flies?: boolean;
  /** One-line note shown on the body card in the creator. */
  trait?: string;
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
  /** High-level combat pattern consumed by the shared threat system. */
  tactic: 'swarm' | 'hunter' | 'siege';
  /** Pixel range at which a strike can connect after its windup. */
  attackRange: number;
  /** Telegraph time between starting an attack and applying damage. */
  attackWindup: number;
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
      { id: 'human', name: 'Human', blurb: 'Balanced. Nothing special, everything adequate.', kind: 'human', speed: 1, carry: 1, might: 1, color: '#e8c39e' },
      { id: 'runner', name: 'Runner', blurb: 'Fast and light. Great scavenger, poor fighter.', kind: 'human', speed: 1.35, carry: 0.7, might: 0.7, color: '#9fe8c3' },
      { id: 'hauler', name: 'Hauler', blurb: 'Slow, strong, huge backpack.', kind: 'human', speed: 0.8, carry: 1.8, might: 1.3, color: '#e89f9f' },
      {
        id: 'flyingcat', name: 'Flying Cat', kind: 'cat',
        blurb: 'Quick and nimble, but can only carry a little at a time.',
        speed: 1.45, carry: 0.5, might: 0.8, flies: true,
        trait: 'Flies over trees and water', color: '#e8b96f',
      },
      {
        id: 'fairy', name: 'Fairy', kind: 'fairy',
        blurb: 'The fastest thing on the map. Tiny hands, tiny punch.',
        speed: 1.75, carry: 0.35, might: 0.5, flies: true,
        trait: 'Flies over trees and water', color: '#f0d46f',
      },
      {
        id: 'dragonling', name: 'Dragonling', kind: 'dragon',
        blurb: 'A hatchling: too heavy to fly yet, but strong and roomy.',
        speed: 0.85, carry: 1.6, might: 1.9,
        trait: 'Hits hardest, walks everywhere', color: '#7fc8a0',
      },
    ],
    threats: [
      {
        id: 'zombie', name: 'Zombie', blurb: 'Slow, tough, surrounds its prey.',
        hp: 30, speed: 42, damage: 9, aggroTiles: 7, weight: 3,
        tactic: 'swarm', attackRange: 28, attackWindup: 0.3, color: '#7fa05a',
      },
      {
        id: 'parasite', name: 'Parasite', blurb: 'Fast, fragile, and hunts exposed survivors.',
        hp: 14, speed: 96, damage: 6, aggroTiles: 12, weight: 2,
        tactic: 'hunter', attackRange: 42, attackWindup: 0.45, color: '#c76fd0',
      },
      {
        id: 'robot', name: 'Robot', blurb: 'Telegraphs heavy blows against walls and people.',
        hp: 55, speed: 52, damage: 16, aggroTiles: 4, weight: 1,
        tactic: 'siege', attackRange: 32, attackWindup: 0.7, color: '#8fb6d6',
      },
    ],
  },
  {
    id: 'mammal',
    name: 'Mammal',
    blurb: 'Ordinary animals, ordinary people. No apocalypse. (Not in this build.)',
    playable: false,
    species: [
      { id: 'person', name: 'Person', blurb: 'A person.', kind: 'human', speed: 1, carry: 1, might: 1, color: '#e8c39e' },
      { id: 'cat', name: 'Cat', blurb: 'An ordinary cat. No wings.', kind: 'cat', speed: 1.4, carry: 0.4, might: 1.2, color: '#9aa3ad' },
    ],
    threats: [],
  },
  {
    id: 'magical',
    name: 'Magical',
    blurb: 'Mermaids and fairies. Different rules entirely. (Not in this build.)',
    playable: false,
    species: [
      { id: 'mermaid', name: 'Mermaid', blurb: 'Moves freely through water. Needs a map with water in it.', kind: 'human', speed: 1.1, carry: 0.9, might: 1, color: '#6fd0c7' },
      { id: 'fairy', name: 'Fairy', blurb: 'Flies over everything, carries almost nothing.', kind: 'fairy', speed: 1.6, carry: 0.3, might: 0.5, flies: true, color: '#f0d46f' },
    ],
    threats: [],
  },
];

export function getMode(id: ModeId): Mode {
  const mode = MODES.find((m) => m.id === id);
  if (!mode) throw new Error(`unknown mode: ${id}`);
  return mode;
}
