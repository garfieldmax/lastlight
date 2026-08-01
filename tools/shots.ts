/**
 * Screenshots the real game in a real GL context. `npm run shots [seed]`
 *
 * Starts Vite in-process, drives a headless Chrome through the menu and the
 * character creator into a run, then captures two representative render states.
 * Writes PNGs to `.shots/` and fails the run if anything hit the browser
 * console.
 *
 * This is the only check that catches shader compile errors, and the only one
 * that shows you whether a change actually looks right. `npm run smoke` proves
 * the numbers; this proves the pixels. Run it after touching anything in
 * `src/render/`.
 *
 * Needs a Chrome or Edge install. Set CHROME_PATH if it is somewhere unusual.
 */

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createLastlightServer } from '../server/index';
import { startHarness } from './browser';

const SEED = process.argv[2] ?? 'lastlight';
const OUT = '.shots';
const PORT = 5199;
const API_PORT = 5200;
const TEMP_ROOT = resolve('.tmp-tests');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
mkdirSync(TEMP_ROOT, { recursive: true });
const temp = mkdtempSync(join(TEMP_ROOT, 'shots-'));

const app = await createLastlightServer({
  port: API_PORT,
  host: '127.0.0.1',
  dataPath: resolve(temp, 'lastlight.sqlite'),
  staticDir: null,
  publicOrigin: `http://localhost:${PORT}`,
  ownerUsername: 'shots',
  ownerPassword: 'shots-passphrase',
  quiet: true,
});
await app.listen();

const { page, wait, finish } = await startHarness({
  port: PORT,
  proxyTarget: `http://127.0.0.1:${API_PORT}`,
  afterClose: async () => {
    await app.close();
    rmSync(temp, { recursive: true, force: true });
  },
});

const shoot = async (name: string, settleMs = 700): Promise<void> => {
  await wait(settleMs);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log(`  ${OUT}/${name}.png`);
};

/** Drives the game state directly. The debug handle is set up in main.ts. */
const pose = (fn: string): Promise<unknown> => page.evaluate(`(${fn})(window.game)`);

const scroll = async (clicks: number): Promise<void> => {
  await page.evaluate((n: number) => {
    const canvas = document.getElementById('game')!;
    for (let i = 0; i < Math.abs(n); i++) {
      canvas.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: n > 0 ? 100 : -100,
          bubbles: true,
          cancelable: true,
        }),
      );
    }
  }, clicks);
};

await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle0' });

// Account -> menu -> creator -> solo room (the same authoritative multiplayer path).
await page.waitForSelector('#account-username', { visible: true });
await page.type('#account-username', 'shots');
await page.type('#account-password', 'shots-passphrase');
await page.click('[data-account-action="login"]');
await page.waitForSelector('#next', { visible: true });
await page.type('#seed', SEED);
await page.click('#next');
await page.waitForSelector('[data-act="begin"]', { visible: true });
await wait(800);
// The preview turntable runs its own WebGL context off the same `buildAvatar`
// the world uses. If the two ever drift, the creator starts advertising a
// character you do not get, so it is worth a frame of its own.
await shoot('00-creator', 400);
await page.click('[data-act="begin"]');
await page.waitForSelector('#start-shared-run', { visible: true });
await shoot('00-lobby', 200);
await page.click('#start-shared-run');
await page.waitForFunction('!!window.game', { timeout: 15000 });
await wait(1500);

// State snapshots must not resize the WebGL backbuffer. Resizing is an entry
// transition (plus real window resize), not part of the 20 Hz network path.
await page.evaluate(() => {
  const debug = window as unknown as {
    renderer: { resize(): void };
    snapshotResizeCalls: number;
  };
  const resize = debug.renderer.resize.bind(debug.renderer);
  debug.snapshotResizeCalls = 0;
  debug.renderer.resize = () => {
    debug.snapshotResizeCalls++;
    resize();
  };
});
await wait(250);
const snapshotResizeCalls = await page.evaluate(
  () => (window as unknown as { snapshotResizeCalls: number }).snapshotResizeCalls,
);
if (snapshotResizeCalls !== 0) {
  throw new Error(`state snapshots resized the WebGL backbuffer ${snapshotResizeCalls} time(s)`);
}

console.log(`\nseed "${SEED}"`);

// A daylight survey catches the generated world, terrain, foliage, structures,
// shadows, sky and HUD in one readable frame.
await scroll(6);
await shoot('01-day-overview');
await scroll(-7);

// A close night fight covers the alternate palette, breached perimeter, player
// bash, every enemy model/effect, and the guard attacks for all avatar bodies.
await page.click('#pause-btn');
await wait(250);
await pose(`(g) => {
  const center = { x: g.base.pos.x + 250, y: g.base.pos.y };
  const kinds = [
    { id: 'zombie', name: 'Zombie', blurb: '', hp: 30, speed: 42, damage: 9, aggroTiles: 7, weight: 3, tactic: 'swarm', attackRange: 28, attackWindup: 0.3, color: '#7fa05a' },
    { id: 'parasite', name: 'Parasite', blurb: '', hp: 14, speed: 96, damage: 6, aggroTiles: 12, weight: 2, tactic: 'hunter', attackRange: 42, attackWindup: 0.45, color: '#c76fd0' },
    { id: 'robot', name: 'Robot', blurb: '', hp: 55, speed: 52, damage: 16, aggroTiles: 4, weight: 1, tactic: 'siege', attackRange: 32, attackWindup: 0.7, color: '#8fb6d6' },
  ];
  g.phase = 'over';
  g.dayProgress = 0.85;
  g.nightsSurvived = 3;
  g.base.wallHp = 0;
  const player = g.players[0];
  player.pos.x = center.x + 130;
  player.pos.y = center.y;
  player.facing.x = -1;
  player.facing.y = 0;
  g.threats = kinds.map((kind, i) => ({
    id: 9000 + i,
    kind,
    pos: { x: center.x - 75, y: center.y + (i - 1) * 100 },
    hp: kind.hp,
    attackTimer: 1 + kind.attackWindup * 0.5,
    attackPending: true,
    attackTargetKind: 'player',
    attackTargetId: player.id,
    attackImpactSerial: 0,
    hurtTimer: i === 0 ? 0.12 : 0,
  }));
  const bodies = ['human', 'cat', 'fairy', 'dragon'];
  const survivorIds = [9100, 9101, 9102, 9105];
  const survivorOffsets = [-125, -40, 40, 125];
  g.survivors.slice(0, 4).forEach((s, i) => {
    s.id = survivorIds[i];
    s.appearance.kind = bodies[i];
    s.status = 'home';
    s.job = 'guard';
    s.activity = 'guarding';
    s.targetThreatId = 9000 + (i % 3);
    s.attackTimer = 0.55;
    s.pos.x = center.x + 45;
    s.pos.y = center.y + survivorOffsets[i];
  });
}`);
await wait(250);
await pose(`(g) => {
  g.players[0].attackTimer = 0.2;
  g.threats.forEach((t, i) => {
    t.pos.x += 27;
    if (i === 1) {
      // Keep one enemy visibly charged while the others show the distinct
      // impact event, so one frame verifies both phases.
      t.attackTimer = 1 + t.kind.attackWindup * 0.15;
      return;
    }
    t.attackTimer = 0.55;
    t.attackPending = false;
    t.attackTargetKind = null;
    t.attackImpactSerial += 1;
  });
}`);
await shoot('02-night-combat');
const combatDrawCalls = await page.evaluate('window.renderer.drawCalls');
console.log(`  combat draw calls: ${combatDrawCalls}`);

await finish();
