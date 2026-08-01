/**
 * Deterministic simulation checks for navigation and survivor work.
 * `npm run ai-smoke`
 */

import assert from 'node:assert/strict';
import { getMode } from '../src/content/modes';
import { dist } from '../src/core/math';
import { CONFIG } from '../src/game/config';
import {
  createNavigationState,
  findPath,
  navigate,
} from '../src/game/navigation';
import { createGame } from '../src/game/state';
import { updateSurvivors } from '../src/game/systems/survivors';
import { spawnWave, updateThreats } from '../src/game/systems/threats';
import type { GameState, Setup, Survivor, Threat } from '../src/game/types';
import { Tile } from '../src/game/types';
import { moveWithCollision, tileCenter } from '../src/game/world';
import { defaultAppearance } from '../src/render/appearance';

function makeGame(seed: number, playerCount = 1): GameState {
  const setup: Setup = {
    mode: 'survival',
    locationId: 'village',
    threatId: 'zombie',
    seed,
  };
  return createGame(
    setup,
    Array.from({ length: playerCount }, (_, index) => ({
      id: `test-player-${index + 1}`,
      username: `tester${index + 1}`,
      speciesId: 'human',
      appearance: { ...defaultAppearance(), name: `Tester ${index + 1}` },
    })),
  );
}

function testAStarAndLargeSteps(): void {
  const tiles = new Uint8Array(CONFIG.mapW * CONFIG.mapH).fill(Tile.Grass);
  const wallX = Math.floor(CONFIG.mapW / 2);
  const gapY = CONFIG.mapH - 8;
  for (let y = 0; y < CONFIG.mapH; y++) {
    if (y !== gapY) tiles[y * CONFIG.mapW + wallX] = Tile.Wall;
  }

  const start = tileCenter(8, 8);
  const goal = tileCenter(CONFIG.mapW - 9, 8);
  const path = findPath(tiles, start, goal);
  assert(path.length > 0, 'A* should route through the wall opening');
  assert(
    path.includes(gapY * CONFIG.mapW + wallX),
    'the route should use the only legal opening',
  );

  const pos = { ...start };
  const navigation = createNavigationState();
  for (let i = 0; i < 180 && dist(pos, goal) > 4; i++) {
    navigate(
      tiles,
      pos,
      navigation,
      goal,
      96,
      0.8,
      CONFIG.navigation.threatRadius,
    );
  }
  assert(dist(pos, goal) <= 4, 'large time steps should follow the route without tunnelling');
}

function testTraversalProfiles(): void {
  const tiles = new Uint8Array(CONFIG.mapW * CONFIG.mapH).fill(Tile.Grass);
  const waterX = Math.floor(CONFIG.mapW / 2);
  for (let y = 0; y < CONFIG.mapH; y++) tiles[y * CONFIG.mapW + waterX] = Tile.Water;
  const start = tileCenter(8, 8);
  const goal = tileCenter(CONFIG.mapW - 9, 8);
  assert.equal(findPath(tiles, start, goal).length, 0, 'ground routes should not cross water');
  assert(findPath(tiles, start, goal, true).length > 0, 'flyers should cross water');
}

function testSweptPlayerCollision(): void {
  const tiles = new Uint8Array(CONFIG.mapW * CONFIG.mapH).fill(Tile.Grass);
  const wallX = 5;
  for (let y = 0; y < CONFIG.mapH; y++) tiles[y * CONFIG.mapW + wallX] = Tile.Wall;

  const radius = 10;
  const wallLeft = wallX * CONFIG.tile;
  const wallRight = (wallX + 1) * CONFIG.tile;

  const forward = tileCenter(2, 4);
  moveWithCollision(tiles, forward, 160, 0, radius);
  assert(
    forward.x <= wallLeft - radius + 0.001,
    'a ×16-sized player move must not cross a one-tile wall',
  );

  const reverse = tileCenter(8, 4);
  moveWithCollision(tiles, reverse, -160, 0, radius);
  assert(
    reverse.x >= wallRight + radius - 0.001,
    'the reverse sweep must stop at the far face of a wall',
  );

  const sliding = tileCenter(3, 3);
  const startY = sliding.y;
  moveWithCollision(tiles, sliding, 96, 96, radius);
  assert(sliding.x <= wallLeft - radius + 0.001, 'diagonal movement must not cross the wall');
  assert(sliding.y > startY + 80, 'a diagonal collision should preserve motion along the wall');

  const flyingTiles = new Uint8Array(CONFIG.mapW * CONFIG.mapH).fill(Tile.Grass);
  for (let y = 0; y < CONFIG.mapH; y++) {
    flyingTiles[y * CONFIG.mapW + 4] = Tile.Tree;
    flyingTiles[y * CONFIG.mapW + 6] = Tile.Wall;
  }
  const flying = tileCenter(2, 4);
  moveWithCollision(flyingTiles, flying, 200, 0, radius, true);
  assert(flying.x > 5 * CONFIG.tile, 'flying movement should cross trees');
  assert(
    flying.x <= 6 * CONFIG.tile - radius + 0.001,
    'flying movement must still stop at walls',
  );
}

function testGeneratedRoutes(): void {
  for (let seed = 1; seed <= 12; seed++) {
    const state = makeGame(seed);
    for (const survivor of state.survivors) {
      assert(
        findPath(state.tiles, survivor.pos, state.base.pos, survivor.flies).length > 0,
        `seed ${seed}: survivor ${survivor.id} should have a route to base`,
      );
    }
  }
}

function testThreatArrival(): void {
  for (let seed = 20; seed < 26; seed++) {
    const state = makeGame(seed);
    for (const survivor of state.survivors) survivor.status = 'waiting';
    state.players[0]!.pos = { ...state.base.pos };
    spawnWave(state, 1);
    const threat = state.threats[0]!;
    const perimeter = CONFIG.base.radiusTiles * CONFIG.tile;
    for (let i = 0; i < 480 && dist(threat.pos, state.base.pos) > perimeter; i++) {
      updateThreats(state, 0.25);
      assert(
        dist(threat.pos, state.base.pos) >= perimeter - 0.01,
        `seed ${seed}: a threat must not penetrate an intact wall`,
      );
    }
    const finalDistance = dist(threat.pos, state.base.pos);
    assert(
      finalDistance <= perimeter + 2,
      `seed ${seed}: edge threat should reach the base perimeter (distance ${finalDistance.toFixed(1)})`,
    );
  }
}

function testLargeStepStopsAtWall(): void {
  const state = makeGame(109);
  for (const survivor of state.survivors) survivor.status = 'waiting';
  state.players[0]!.pos = { ...state.base.pos };
  const perimeter = CONFIG.base.radiusTiles * CONFIG.tile;
  const threat = makeThreat(state, 1, {
    x: state.base.pos.x + perimeter + 1,
    y: state.base.pos.y,
  });
  state.threats = [threat];
  const wallBefore = state.base.wallHp;
  updateThreats(state, 0.8);
  assert(
    dist(threat.pos, state.base.pos) >= perimeter - 0.01,
    'a ×16-sized update must stop a threat at the intact wall',
  );
  assert.equal(state.base.wallHp, wallBefore, 'arriving at the wall must not skip its windup');
}

function prepareWorker(
  state: GameState,
  job: 'forager' | 'builder' | 'guard',
  index = 0,
): Survivor {
  const survivor = state.survivors[index]!;
  survivor.status = 'home';
  survivor.job = job;
  survivor.activity = 'idle';
  survivor.pos = { ...state.base.pos };
  survivor.workSite = null;
  survivor.carriedFood = 0;
  survivor.targetThreatId = null;
  survivor.attackTimer = 0;
  survivor.navigation = createNavigationState();
  return survivor;
}

function makeThreat(
  state: GameState,
  kindIndex: number,
  pos: { x: number; y: number },
  hp = 1000,
): Threat {
  return {
    id: state.nextId++,
    kind: getMode('survival').threats[kindIndex]!,
    pos,
    hp,
    attackTimer: 0,
    attackPending: false,
    attackTargetKind: null,
    attackTargetId: null,
    attackImpactSerial: 0,
    hurtTimer: 0,
    navigation: createNavigationState(),
  };
}

function testForagerLoop(): void {
  const state = makeGame(101);
  prepareWorker(state, 'forager');
  const before = state.store.food;
  for (let i = 0; i < 480; i++) updateSurvivors(state, 0.25);
  assert(
    state.store.food >= before + CONFIG.jobs.forageFoodPerTrip,
    'a forager should travel, gather, return and deposit food',
  );
}

function testForagerNightRecall(): void {
  const state = makeGame(110);
  const forager = prepareWorker(state, 'forager');
  const perimeter = CONFIG.base.radiusTiles * CONFIG.tile;
  for (let i = 0; i < 240 && dist(forager.pos, state.base.pos) <= perimeter; i++) {
    updateSurvivors(state, 0.25);
  }
  assert(
    dist(forager.pos, state.base.pos) > perimeter,
    'a daytime forager should physically leave the safe perimeter',
  );
  state.night = true;
  updateSurvivors(state, 0.25);
  assert.equal(forager.activity, 'returning', 'nightfall should recall an exposed forager');
  for (let i = 0; i < 240 && dist(forager.pos, state.base.pos) > perimeter; i++) {
    updateSurvivors(state, 0.25);
  }
  assert(
    dist(forager.pos, state.base.pos) <= perimeter,
    'a recalled forager should return inside the perimeter',
  );
  for (let i = 0; i < 40; i++) updateSurvivors(state, 0.25);
  assert(
    dist(forager.pos, state.base.pos) <= perimeter,
    'a forager should remain inside while it is night',
  );
}

function testBuilderLoop(): void {
  const state = makeGame(102);
  prepareWorker(state, 'builder');
  state.base.wallHp = state.base.wallMaxHp - 40;
  state.store.scrap = 20;
  const hpBefore = state.base.wallHp;
  const scrapBefore = state.store.scrap;
  for (let i = 0; i < 80; i++) updateSurvivors(state, 0.25);
  assert(state.base.wallHp > hpBefore, 'a builder should travel to the wall and repair it');
  assert(state.store.scrap < scrapBefore, 'builder repairs should consume scrap');
}

function testIndividualGuardTarget(): void {
  const state = makeGame(103);
  prepareWorker(state, 'guard');
  const threatAtOffset = (offset: number): Threat =>
    makeThreat(state, 0, {
      x: state.base.pos.x + CONFIG.base.radiusTiles * CONFIG.tile + offset,
      y: state.base.pos.y,
    });
  const first = threatAtOffset(12);
  const second = threatAtOffset(28);
  state.threats = [first, second];
  for (let i = 0; i < 24; i++) updateSurvivors(state, 0.25);
  const damaged = [first, second].filter((threat) => threat.hp < 1000);
  assert.equal(damaged.length, 1, 'one guard should damage one selected target, not every target');
}

function testGuardTargetDistribution(): void {
  const state = makeGame(104);
  const firstGuard = prepareWorker(state, 'guard', 0);
  const secondGuard = prepareWorker(state, 'guard', 1);
  state.threats = [
    makeThreat(state, 0, {
      x: state.base.pos.x + CONFIG.base.radiusTiles * CONFIG.tile + 10,
      y: state.base.pos.y - 12,
    }),
    makeThreat(state, 2, {
      x: state.base.pos.x + CONFIG.base.radiusTiles * CONFIG.tile + 24,
      y: state.base.pos.y + 12,
    }),
  ];
  updateSurvivors(state, 0.1);
  assert.notEqual(
    firstGuard.targetThreatId,
    secondGuard.targetThreatId,
    'multiple guards should spread their initial claims across the wave',
  );
}

function simulateGuardDamage(dt: number): number {
  const state = makeGame(111);
  const guard = prepareWorker(state, 'guard');
  for (let i = 1; i < state.survivors.length; i++) {
    state.survivors[i]!.status = 'waiting';
  }
  const threat = makeThreat(state, 0, {
    x: state.base.pos.x + CONFIG.base.radiusTiles * CONFIG.tile + 10,
    y: state.base.pos.y,
  }, 1_000_000);
  state.threats = [threat];
  for (let i = 0; i < 240 && guard.activity !== 'guarding'; i++) {
    updateSurvivors(state, 0.05);
  }
  assert.equal(guard.activity, 'guarding', 'guard should reach its response post');
  threat.hp = 1_000_000;
  guard.attackTimer = 0;
  let elapsed = 0;
  while (elapsed < 30) {
    const step = Math.min(dt, 30 - elapsed);
    updateSurvivors(state, step);
    elapsed += step;
  }
  return 1_000_000 - threat.hp;
}

function testGuardDamageTimeScaleInvariant(): void {
  const damages = [1 / 60, 0.267, 0.8].map(simulateGuardDamage);
  assert(
    Math.max(...damages) - Math.min(...damages) < 0.001,
    `guard damage should not depend on time scale: ${damages.join(', ')}`,
  );
}

function simulateThreatDamage(dt: number): number {
  const state = makeGame(112);
  for (const survivor of state.survivors) survivor.status = 'waiting';
  state.players[0]!.pos = { ...state.base.pos };
  state.base.wallHp = 1_000_000;
  state.base.wallMaxHp = 1_000_000;
  const perimeter = CONFIG.base.radiusTiles * CONFIG.tile;
  state.threats = [
    makeThreat(state, 2, {
      x: state.base.pos.x + perimeter,
      y: state.base.pos.y,
    }),
  ];
  let elapsed = 0;
  while (elapsed < 30) {
    const step = Math.min(dt, 30 - elapsed);
    updateThreats(state, step);
    elapsed += step;
  }
  return 1_000_000 - state.base.wallHp;
}

function testThreatDamageTimeScaleInvariant(): void {
  const damages = [1 / 60, 0.267, 0.8].map(simulateThreatDamage);
  assert(
    Math.max(...damages) - Math.min(...damages) < 0.001,
    `threat damage should not depend on time scale: ${damages.join(', ')}`,
  );
}

function testAttackWindup(): void {
  const state = makeGame(105);
  state.base.wallHp = 0;
  const threat = makeThreat(
    state,
    0,
    { x: state.players[0]!.pos.x + 20, y: state.players[0]!.pos.y },
    100,
  );
  state.threats = [threat];
  const hpBefore = state.players[0]!.hp;
  updateThreats(state, 0.05);
  assert(threat.attackPending, 'an in-range attacker should enter a telegraphed windup');
  assert.equal(threat.attackImpactSerial, 0, 'starting a windup is not an impact event');
  assert.equal(state.players[0]!.hp, hpBefore, 'windup should not deal immediate damage');
  updateThreats(state, threat.kind.attackWindup + 0.02);
  assert.equal(threat.attackImpactSerial, 1, 'resolving a windup should emit one impact event');
  assert(state.players[0]!.hp < hpBefore, 'damage should land after the windup');
}

function testWindupCanMiss(): void {
  const state = makeGame(108);
  state.base.wallHp = 0;
  const threat = makeThreat(
    state,
    0,
    { x: state.players[0]!.pos.x + 20, y: state.players[0]!.pos.y },
    100,
  );
  state.threats = [threat];
  const hpBefore = state.players[0]!.hp;
  updateThreats(state, 0.05);
  state.players[0]!.pos.x += 160;
  updateThreats(state, threat.kind.attackWindup + 0.02);
  assert.equal(state.players[0]!.hp, hpBefore, 'leaving attack reach during windup should cause a miss');
}

function testHunterPriority(): void {
  const state = makeGame(106);
  state.base.wallHp = 0;
  const survivor = prepareWorker(state, 'builder');
  const parasite = makeThreat(
    state,
    1,
    { x: state.base.pos.x + 16, y: state.base.pos.y },
    100,
  );
  state.players[0]!.pos = { x: parasite.pos.x + 8, y: parasite.pos.y };
  survivor.pos = { x: parasite.pos.x + 20, y: parasite.pos.y };
  state.threats = [parasite];
  const playerHp = state.players[0]!.hp;
  const survivorHp = survivor.hp;
  updateThreats(state, 0.05);
  updateThreats(state, parasite.kind.attackWindup + 0.02);
  assert.equal(state.players[0]!.hp, playerHp, 'a hunter should ignore the closer player when prey is exposed');
  assert(survivor.hp < survivorHp, 'a hunter should strike the exposed survivor');
}

function testSiegeContinuesAfterBreach(): void {
  const state = makeGame(107);
  state.base.wallHp = 0;
  const robot = makeThreat(state, 2, {
    x: state.base.pos.x + CONFIG.base.radiusTiles * CONFIG.tile + 90,
    y: state.base.pos.y,
  });
  state.threats = [robot];
  const before = dist(robot.pos, state.players[0]!.pos);
  for (let i = 0; i < 20; i++) updateThreats(state, 0.1);
  assert(
    dist(robot.pos, state.players[0]!.pos) < before,
    'a siege attacker should pursue people after the wall is breached',
  );
}

function testThreatTargetsNearestPlayer(): void {
  const state = makeGame(113, 2);
  state.base.wallHp = 0;
  for (const survivor of state.survivors) survivor.status = 'waiting';
  const [first, second] = state.players;
  first!.pos = { x: state.base.pos.x - 180, y: state.base.pos.y };
  second!.pos = { x: state.base.pos.x + 20, y: state.base.pos.y };
  const threat = makeThreat(state, 0, { x: state.base.pos.x + 28, y: state.base.pos.y });
  state.threats = [threat];
  updateThreats(state, 0.05);
  assert.equal(
    threat.attackTargetId,
    second!.id,
    'a threat windup should lock onto the nearest exposed player identity',
  );
}

testAStarAndLargeSteps();
testTraversalProfiles();
testSweptPlayerCollision();
testGeneratedRoutes();
testThreatArrival();
testLargeStepStopsAtWall();
testForagerLoop();
testForagerNightRecall();
testBuilderLoop();
testIndividualGuardTarget();
testGuardTargetDistribution();
testGuardDamageTimeScaleInvariant();
testThreatDamageTimeScaleInvariant();
testAttackWindup();
testWindupCanMiss();
testHunterPriority();
testSiegeContinuesAfterBreach();
testThreatTargetsNearestPlayer();

console.log(
  'AI smoke ok: swept collision, navigation, wall bounds, jobs, recall, multiplayer targeting, time-scale combat and threat tactics',
);
