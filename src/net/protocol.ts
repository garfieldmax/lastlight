import { getMode } from '../content/modes';
import type { Vec } from '../core/math';
import type {
  Building,
  Container,
  GameState,
  LogEntry,
  Player,
  PlayerCommand,
  Setup,
  Survivor,
} from '../game/types';
import type { Appearance } from '../render/appearance';

export interface AccountProfile {
  id: string;
  username: string;
  speciesId: string;
  appearance: Appearance;
}

export interface LobbyMember {
  id: string;
  username: string;
  speciesId: string;
  appearance: Appearance;
  connected: boolean;
}

export type ClientMessage =
  | { type: 'input'; command: PlayerCommand }
  | { type: 'ping'; id: number; sentAt: number }
  | { type: 'start' }
  | { type: 'time'; paused: boolean; scale: 1 | 4 | 16 }
  | { type: 'debug-advance' };

export type ServerMessage =
  | {
      type: 'welcome';
      playerId: string;
      hostId: string;
      roomToken: string;
    }
  | {
      type: 'lobby';
      hostId: string;
      members: LobbyMember[];
      joinUrl: string;
      setup: Setup;
    }
  | {
      type: 'state';
      hostId: string;
      paused: boolean;
      timeScale: 1 | 4 | 16;
      serverTickMs: number;
      state: WireGameState;
    }
  | { type: 'pong'; id: number; sentAt: number }
  | { type: 'error'; message: string };

type PlayerProfile = Pick<Player, 'id' | 'username' | 'appearance' | 'maxHp' | 'species'>;
type SurvivorProfile = Pick<Survivor, 'id' | 'name' | 'appearance' | 'speciesId' | 'flies'>;

interface WireWorld {
  tiles: number[];
  buildings: Building[];
  containers: Container[];
  players: PlayerProfile[];
  survivors: SurvivorProfile[];
  basePos: Vec;
}

type WirePlayer = [
  id: string,
  connected: 0 | 1,
  x: number,
  y: number,
  hp: number,
  food: number,
  scrap: number,
  meds: number,
  attackTimer: number,
  attackPending: 0 | 1,
  invulnTimer: number,
  facingX: number,
  facingY: number,
  searchProgress: number,
  searchTargetId: number | null,
  prompt: string | null,
];

type WireSurvivor = [
  id: number,
  x: number,
  y: number,
  hp: number,
  status: number,
  followingPlayerId: string | null,
  job: number,
  activity: number,
  activityTimer: number,
  carriedFood: number,
  workX: number | null,
  workY: number | null,
  targetThreatId: number | null,
  attackTimer: number,
  attackPending: 0 | 1,
];

type WireThreat = [
  id: number,
  kindId: string,
  x: number,
  y: number,
  hp: number,
  attackTimer: number,
  attackPending: 0 | 1,
  attackTargetKind: number,
  attackTargetId: string | number | null,
  attackImpactSerial: number,
  hurtTimer: number,
];

export interface WireGameState {
  id: string;
  setup: Setup;
  world: WireWorld | null;
  phase: GameState['phase'];
  elapsed: number;
  prepRemaining: number;
  dayProgress: number;
  night: boolean;
  nightsSurvived: number;
  players: WirePlayer[];
  base: [wallLevel: number, wallHp: number, wallMaxHp: number];
  store: [food: number, scrap: number, meds: number];
  survivors: WireSurvivor[];
  threats: WireThreat[];
  containerAmounts: Array<[id: number, amount: number]>;
  log: LogEntry[];
  gameOverReason: string | null;
  starving: boolean;
}

const SURVIVOR_STATUSES = ['waiting', 'following', 'home'] as const;
const JOBS = ['forager', 'builder', 'guard'] as const;
const ACTIVITIES = [
  'waiting',
  'following',
  'idle',
  'to-forage',
  'foraging',
  'returning',
  'to-build',
  'building',
  'to-guard',
  'guarding',
  'retreating',
] as const;
const TARGET_KINDS = [null, 'wall', 'player', 'survivor'] as const;

export function toWireState(
  state: GameState,
  includeWorld: boolean,
  initialContainerAmounts: ReadonlyMap<number, number>,
): WireGameState {
  return {
    id: state.id,
    setup: state.setup,
    world: includeWorld
      ? {
          tiles: Array.from(state.tiles),
          buildings: state.buildings,
          containers: state.containers,
          players: state.players.map(({ id, username, appearance, maxHp, species }) => ({
            id,
            username,
            appearance,
            maxHp,
            species,
          })),
          survivors: state.survivors.map(({ id, name, appearance, speciesId, flies }) => ({
            id,
            name,
            appearance,
            speciesId,
            flies,
          })),
          basePos: state.base.pos,
        }
      : null,
    phase: state.phase,
    elapsed: precise(state.elapsed),
    prepRemaining: precise(state.prepRemaining),
    dayProgress: precise(state.dayProgress),
    night: state.night,
    nightsSurvived: state.nightsSurvived,
    players: state.players.map((player) => [
      player.id,
      flag(player.connected),
      position(player.pos.x),
      position(player.pos.y),
      precise(player.hp),
      precise(player.carrying.food),
      precise(player.carrying.scrap),
      precise(player.carrying.meds),
      precise(player.attackTimer),
      flag(player.attackPending),
      precise(player.invulnTimer),
      precise(player.facing.x),
      precise(player.facing.y),
      precise(player.searchProgress),
      player.searchTargetId,
      player.prompt,
    ]),
    base: [state.base.wallLevel, precise(state.base.wallHp), precise(state.base.wallMaxHp)],
    store: [precise(state.store.food), precise(state.store.scrap), precise(state.store.meds)],
    survivors: state.survivors.map((survivor) => [
      survivor.id,
      position(survivor.pos.x),
      position(survivor.pos.y),
      precise(survivor.hp),
      code(SURVIVOR_STATUSES, survivor.status),
      survivor.followingPlayerId,
      code(JOBS, survivor.job),
      code(ACTIVITIES, survivor.activity),
      precise(survivor.activityTimer),
      precise(survivor.carriedFood),
      survivor.workSite ? position(survivor.workSite.x) : null,
      survivor.workSite ? position(survivor.workSite.y) : null,
      survivor.targetThreatId,
      precise(survivor.attackTimer),
      flag(survivor.attackPending),
    ]),
    threats: state.threats.map((threat) => [
      threat.id,
      threat.kind.id,
      position(threat.pos.x),
      position(threat.pos.y),
      precise(threat.hp),
      precise(threat.attackTimer),
      flag(threat.attackPending),
      code(TARGET_KINDS, threat.attackTargetKind),
      threat.attackTargetId,
      threat.attackImpactSerial,
      precise(threat.hurtTimer),
    ]),
    containerAmounts: state.containers
      .filter((container) => container.amount !== initialContainerAmounts.get(container.id))
      .map((container) => [container.id, precise(container.amount)]),
    log: state.log,
    gameOverReason: state.gameOverReason,
    starving: state.starving,
  };
}

export function fromWireState(state: WireGameState, previous?: GameState | null): GameState {
  const prior = previous?.id === state.id ? previous : null;
  const playerProfiles: PlayerProfile[] = state.world?.players ?? prior?.players ?? [];
  const survivorProfiles: SurvivorProfile[] = state.world?.survivors ?? prior?.survivors ?? [];
  const containerProfiles = state.world?.containers ?? prior?.containers;
  const tiles = state.world ? Uint8Array.from(state.world.tiles) : prior?.tiles;
  const buildings = state.world?.buildings ?? prior?.buildings;
  const basePos = state.world?.basePos ?? prior?.base.pos;
  if (!tiles || !buildings || !containerProfiles || !basePos) {
    throw new Error('State snapshot arrived without its world data.');
  }

  const playersById = new Map(playerProfiles.map((player) => [player.id, player]));
  const survivorsById = new Map(survivorProfiles.map((survivor) => [survivor.id, survivor]));
  const threatKinds = getMode(state.setup.mode).threats;
  const previousThreats = new Map(prior?.threats.map((threat) => [threat.id, threat.kind]) ?? []);
  const changedContainerAmounts = new Map(state.containerAmounts);

  return {
    id: state.id,
    setup: state.setup,
    phase: state.phase,
    elapsed: state.elapsed,
    prepRemaining: state.prepRemaining,
    dayProgress: state.dayProgress,
    night: state.night,
    nightsSurvived: state.nightsSurvived,
    waveSpawned: prior?.waveSpawned ?? false,
    tiles,
    buildings,
    containers: containerProfiles.map((container) => {
      const amount = changedContainerAmounts.get(container.id) ?? container.amount;
      if (amount === container.amount && container.searched === (amount <= 0)) return container;
      return { ...container, amount, searched: amount <= 0 };
    }),
    players: state.players.map((wire) => {
      const [
        id,
        connected,
        x,
        y,
        hp,
        food,
        scrap,
        meds,
        attackTimer,
        attackPending,
        invulnTimer,
        facingX,
        facingY,
        searchProgress,
        searchTargetId,
        prompt,
      ] = wire;
      const profile = playersById.get(id);
      if (!profile) throw new Error(`State snapshot is missing profile for player ${id}.`);
      return {
        ...profile,
        connected: connected === 1,
        pos: { x, y },
        hp,
        carrying: { food, scrap, meds },
        attackTimer,
        attackPending: attackPending === 1,
        invulnTimer,
        facing: { x: facingX, y: facingY },
        searchProgress,
        searchTargetId,
        prompt,
      };
    }),
    base: {
      pos: basePos,
      wallLevel: state.base[0],
      wallHp: state.base[1],
      wallMaxHp: state.base[2],
    },
    store: { food: state.store[0], scrap: state.store[1], meds: state.store[2] },
    survivors: state.survivors.map((wire) => {
      const [
        id,
        x,
        y,
        hp,
        status,
        followingPlayerId,
        job,
        activity,
        activityTimer,
        carriedFood,
        workX,
        workY,
        targetThreatId,
        attackTimer,
        attackPending,
      ] = wire;
      const profile = survivorsById.get(id);
      if (!profile) throw new Error(`State snapshot is missing profile for survivor ${id}.`);
      return {
        ...profile,
        pos: { x, y },
        hp,
        status: value(SURVIVOR_STATUSES, status, 'survivor status'),
        followingPlayerId,
        job: value(JOBS, job, 'survivor job'),
        activity: value(ACTIVITIES, activity, 'survivor activity'),
        activityTimer,
        carriedFood,
        workSite: workX === null || workY === null ? null : { x: workX, y: workY },
        targetThreatId,
        attackTimer,
        attackPending: attackPending === 1,
        navigation: prior?.survivors.find((survivor) => survivor.id === id)?.navigation ?? {
          path: [],
          cursor: 0,
          goalIndex: null,
          repathIn: 0,
          stuckFor: 0,
        },
      };
    }),
    threats: state.threats.map((wire) => {
      const [
        id,
        kindId,
        x,
        y,
        hp,
        attackTimer,
        attackPending,
        attackTargetKind,
        attackTargetId,
        attackImpactSerial,
        hurtTimer,
      ] = wire;
      const kind =
        previousThreats.get(id) ?? threatKinds.find((candidate) => candidate.id === kindId);
      if (!kind) throw new Error(`State snapshot has unknown threat kind ${kindId}.`);
      return {
        id,
        kind,
        pos: { x, y },
        hp,
        attackTimer,
        attackPending: attackPending === 1,
        attackTargetKind: value(TARGET_KINDS, attackTargetKind, 'attack target kind'),
        attackTargetId,
        attackImpactSerial,
        hurtTimer,
        navigation: prior?.threats.find((threat) => threat.id === id)?.navigation ?? {
          path: [],
          cursor: 0,
          goalIndex: null,
          repathIn: 0,
          stuckFor: 0,
        },
      };
    }),
    log: state.log,
    gameOverReason: state.gameOverReason,
    starving: state.starving,
    nextId: prior?.nextId ?? 0,
    runtime: prior?.runtime ?? { trickleCarry: 0, starveTick: 0, threatRngState: 0 },
  };
}

function flag(value: boolean): 0 | 1 {
  return value ? 1 : 0;
}

function position(value: number): number {
  return Math.round(value * 100) / 100;
}

function precise(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}

function code<T>(values: readonly T[], wanted: T): number {
  const index = values.indexOf(wanted);
  if (index < 0) throw new Error(`Cannot encode unknown protocol value ${String(wanted)}.`);
  return index;
}

function value<T>(values: readonly T[], index: number, label: string): T {
  const decoded = values[index];
  if (decoded === undefined) throw new Error(`State snapshot has unknown ${label} ${index}.`);
  return decoded;
}
