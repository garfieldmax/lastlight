import type { LocationId } from '../content/locations';
import type { ModeId, Species, ThreatKind } from '../content/modes';
import type { Vec } from '../core/math';
import type { Appearance } from '../render/appearance';

export const Tile = {
  Grass: 0,
  Road: 1,
  Tree: 2,
  Water: 3,
  Floor: 4,
  Wall: 5,
} as const;

export type TileId = (typeof Tile)[keyof typeof Tile];

export type Phase = 'prep' | 'apocalypse' | 'over';

export type ResourceId = 'food' | 'scrap' | 'meds';

export type Resources = Record<ResourceId, number>;

export type JobId = 'forager' | 'builder' | 'guard';

export type SurvivorActivity =
  | 'waiting'
  | 'following'
  | 'idle'
  | 'to-forage'
  | 'foraging'
  | 'returning'
  | 'to-build'
  | 'building'
  | 'to-guard'
  | 'guarding'
  | 'retreating';

/**
 * Derived route state. It lives with the actor so AI remains deterministic and
 * inspectable through `window.game`; a future save loader can safely clear it
 * and let the actor replan.
 */
export interface NavigationState {
  path: number[];
  cursor: number;
  goalIndex: number | null;
  repathIn: number;
  stuckFor: number;
}

/** A doorway plus the direction that leads out of the building. */
export interface Doorway {
  x: number;
  y: number;
  dx: number;
  dy: number;
}

export interface Building {
  x: number;
  y: number;
  w: number;
  h: number;
  isBase: boolean;
  /**
   * Where the generator punched the door. Gameplay does not use it — the tile
   * is simply walkable — but the renderer needs it to put an actual door there
   * instead of guessing a wall to leave out.
   */
  door: Doorway;
}

export interface Container {
  id: number;
  pos: Vec;
  kind: ResourceId;
  amount: number;
  searched: boolean;
}

export interface Survivor {
  id: number;
  name: string;
  appearance: Appearance;
  /** Which species they are, for flavour and for how they travel. */
  speciesId: string;
  flies: boolean;
  pos: Vec;
  hp: number;
  /** `waiting` = still out in the world, `following` = escorted, `home` = in the base. */
  status: 'waiting' | 'following' | 'home';
  /** The player who rescued this survivor; only meaningful while following. */
  followingPlayerId: string | null;
  job: JobId;
  activity: SurvivorActivity;
  activityTimer: number;
  carriedFood: number;
  workSite: Vec | null;
  targetThreatId: number | null;
  attackTimer: number;
  /** True between the start of a swing and the frame its damage lands. */
  attackPending: boolean;
  navigation: NavigationState;
}

export interface Threat {
  id: number;
  kind: ThreatKind;
  pos: Vec;
  hp: number;
  attackTimer: number;
  /** True during the telegraphed portion of an attack cycle. */
  attackPending: boolean;
  attackTargetKind: 'wall' | 'player' | 'survivor' | null;
  attackTargetId: string | number | null;
  /** Monotonic event counter used to trigger impact/recovery visuals. */
  attackImpactSerial: number;
  /** Rendered flash when damaged. */
  hurtTimer: number;
  navigation: NavigationState;
}

export interface Base {
  pos: Vec;
  wallLevel: number;
  wallHp: number;
  wallMaxHp: number;
}

export interface Player {
  /** Stable account id. It also identifies this player in network commands. */
  id: string;
  username: string;
  appearance: Appearance;
  connected: boolean;
  pos: Vec;
  hp: number;
  maxHp: number;
  species: Species;
  /** What is currently in the backpack, not yet deposited. */
  carrying: Resources;
  attackTimer: number;
  /** True between the start of a swing and the frame its damage lands. */
  attackPending: boolean;
  invulnTimer: number;
  facing: Vec;
  searchProgress: number;
  searchTargetId: number | null;
  /** Context-sensitive action hint, computed independently for each player. */
  prompt: string | null;
}

/** Choices shared by everyone in one run. */
export interface Setup {
  mode: ModeId;
  locationId: LocationId;
  threatId: string;
  seed: number;
}

/** Account-owned character data copied into a run when it starts. */
export interface PlayerSetup {
  id: string;
  username: string;
  speciesId: string;
  appearance: Appearance;
}

export type PlayerAction =
  | 'attack'
  | 'interact'
  | 'reinforce'
  | 'heal'
  | 'job-forager'
  | 'job-builder'
  | 'job-guard';

/** One server tick's input. Movement is already rotated into world axes. */
export interface PlayerCommand {
  move: Vec;
  interactHeld: boolean;
  actions: PlayerAction[];
}

export interface LogEntry {
  text: string;
  tone: 'info' | 'good' | 'bad';
  at: number;
}

export interface GameState {
  id: string;
  setup: Setup;
  phase: Phase;
  /** Seconds elapsed since the run started. */
  elapsed: number;
  /** Seconds remaining in the prep phase; 0 once the apocalypse starts. */
  prepRemaining: number;
  /** 0..1 through the current day/night cycle. */
  dayProgress: number;
  night: boolean;
  nightsSurvived: number;
  /** Set when a night wave has already been spawned for the current night. */
  waveSpawned: boolean;

  tiles: Uint8Array;
  buildings: Building[];
  containers: Container[];

  players: Player[];
  base: Base;
  store: Resources;
  survivors: Survivor[];
  threats: Threat[];

  log: LogEntry[];
  gameOverReason: string | null;
  starving: boolean;
  nextId: number;
  /** Per-run accumulators and PRNG state; never shared between rooms. */
  runtime: {
    trickleCarry: number;
    starveTick: number;
    threatRngState: number;
  };
}
