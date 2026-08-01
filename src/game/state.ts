import { getLocation } from '../content/locations';
import { getMode } from '../content/modes';
import { Rng } from '../core/rng';
import { randomAppearance } from '../render/appearance';
import { CONFIG } from './config';
import { createNavigationState } from './navigation';
import type { GameState, LogEntry, Player, PlayerSetup, Setup, Survivor } from './types';
import { findOpenNear, generateWorld, tileCenter } from './world';

const FIRST_NAMES = [
  'Mira', 'Tobin', 'Alek', 'Nessa', 'Roos', 'Ivar', 'Petra', 'Cole', 'Sanne',
  'Bram', 'Yuki', 'Odell', 'Halina', 'Marek', 'Juno', 'Silas', 'Wren', 'Otto',
];

export function createGame(
  setup: Setup,
  playerSetups: PlayerSetup[],
  id = `run-${setup.seed}`,
): GameState {
  if (playerSetups.length < 1 || playerSetups.length > 2) {
    throw new Error('a Lastlight run requires one or two players');
  }
  const mode = getMode(setup.mode);
  const loc = getLocation(setup.locationId);
  const rng = new Rng(setup.seed);

  const world = generateWorld(loc, rng);
  let nextId = world.nextId;

  // Survivors wait inside random non-base buildings.
  const shelters = world.buildings.filter((b) => !b.isBase);
  const survivors: Survivor[] = [];
  for (let i = 0; i < loc.survivors && shelters.length > 0; i++) {
    const b = rng.pick(shelters);
    const pos = findOpenNear(
      world.tiles,
      tileCenter(b.x + Math.floor(b.w / 2), b.y + Math.floor(b.h / 2)),
    );
    // Survivors are drawn from the same pool of bodies the player picks from,
    // so the base fills up with people, cats, fairies and dragonlings.
    const kin = rng.pick(mode.species);
    const name = rng.pick(FIRST_NAMES);
    survivors.push({
      id: nextId++,
      name,
      appearance: randomAppearance(rng, name, kin.kind),
      speciesId: kin.id,
      flies: kin.flies === true,
      pos,
      hp: 40,
      status: 'waiting',
      followingPlayerId: null,
      job: 'forager',
      activity: 'waiting',
      activityTimer: 0,
      carriedFood: 0,
      workSite: null,
      targetThreatId: null,
      attackTimer: 0,
      attackPending: false,
      navigation: createNavigationState(),
    });
  }

  const wallMaxHp = CONFIG.base.wallHpPerLevel;
  const players: Player[] = playerSetups.map((entry, index) => {
    const species = mode.species.find((candidate) => candidate.id === entry.speciesId);
    if (!species) throw new Error(`unknown species ${entry.speciesId}`);
    const offset = (index - (playerSetups.length - 1) / 2) * 28;
    const pos = findOpenNear(world.tiles, {
      x: world.basePos.x + offset,
      y: world.basePos.y,
    });
    return {
      id: entry.id,
      username: entry.username,
      appearance: { ...entry.appearance },
      connected: true,
      pos,
      hp: CONFIG.player.maxHp,
      maxHp: CONFIG.player.maxHp,
      species,
      carrying: { food: 0, scrap: 0, meds: 0 },
      attackTimer: 0,
      attackPending: false,
      invulnTimer: 0,
      facing: { x: 0, y: 1 },
      searchProgress: 0,
      searchTargetId: null,
      prompt: null,
    };
  });

  const state: GameState = {
    id,
    setup,
    phase: 'prep',
    elapsed: 0,
    prepRemaining: CONFIG.prepSeconds,
    dayProgress: 0,
    night: false,
    nightsSurvived: 0,
    waveSpawned: false,

    tiles: world.tiles,
    buildings: world.buildings,
    containers: world.containers,

    players,

    base: {
      pos: world.basePos,
      wallLevel: 1,
      wallHp: wallMaxHp,
      wallMaxHp,
    },

    store: {
      food: CONFIG.base.startFood,
      scrap: CONFIG.base.startScrap,
      meds: CONFIG.base.startMeds,
    },

    survivors,
    threats: [],

    log: [],
    gameOverReason: null,
    starving: false,
    nextId,
    runtime: {
      trickleCarry: 0,
      starveTick: 0,
      threatRngState: (setup.seed ^ 0xbeef) >>> 0,
    },
  };

  pushLog(state, `Ten minutes. Take what you can carry.`, 'info');
  return state;
}

export function pushLog(state: GameState, text: string, tone: LogEntry['tone']): void {
  state.log.unshift({ text, tone, at: state.elapsed });
  if (state.log.length > 40) state.log.length = 40;
}

export function carryCapacity(player: Player): number {
  return Math.round(CONFIG.player.baseCarry * player.species.carry);
}

export function carriedTotal(player: Player): number {
  const c = player.carrying;
  return c.food + c.scrap + c.meds;
}

export function playerById(state: GameState, id: string): Player | null {
  return state.players.find((player) => player.id === id) ?? null;
}

export function homeSurvivors(state: GameState): Survivor[] {
  return state.survivors.filter((s) => s.status === 'home');
}
