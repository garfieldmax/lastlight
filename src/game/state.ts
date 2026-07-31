import { getLocation } from '../content/locations';
import { getMode } from '../content/modes';
import { Rng } from '../core/rng';
import { randomAppearance } from '../render/appearance';
import { CONFIG } from './config';
import { createNavigationState } from './navigation';
import type { GameState, LogEntry, Setup, Survivor } from './types';
import { findOpenNear, generateWorld, tileCenter } from './world';

const FIRST_NAMES = [
  'Mira', 'Tobin', 'Alek', 'Nessa', 'Roos', 'Ivar', 'Petra', 'Cole', 'Sanne',
  'Bram', 'Yuki', 'Odell', 'Halina', 'Marek', 'Juno', 'Silas', 'Wren', 'Otto',
];

export function createGame(setup: Setup): GameState {
  const mode = getMode(setup.mode);
  const loc = getLocation(setup.locationId);
  const species = mode.species.find((s) => s.id === setup.speciesId) ?? mode.species[0]!;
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

  const state: GameState = {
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

    player: {
      pos: { ...world.basePos },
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
    },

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
    prompt: null,
  };

  pushLog(state, `Ten minutes. Take what you can carry.`, 'info');
  return state;
}

export function pushLog(state: GameState, text: string, tone: LogEntry['tone']): void {
  state.log.unshift({ text, tone, at: state.elapsed });
  if (state.log.length > 40) state.log.length = 40;
}

export function carryCapacity(state: GameState): number {
  return Math.round(CONFIG.player.baseCarry * state.player.species.carry);
}

export function carriedTotal(state: GameState): number {
  const c = state.player.carrying;
  return c.food + c.scrap + c.meds;
}

export function homeSurvivors(state: GameState): Survivor[] {
  return state.survivors.filter((s) => s.status === 'home');
}
