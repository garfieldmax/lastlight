/**
 * Screenshots the real game in a real GL context. `npm run shots [seed]`
 *
 * Starts Vite in-process, drives a headless Chrome through the menu and the
 * character creator into a run, then poses the world and photographs it at
 * several times of day. Writes PNGs to `.shots/` and fails the run if anything
 * hit the browser console.
 *
 * This is the only check that catches shader compile errors, and the only one
 * that shows you whether a change actually looks right. `npm run smoke` proves
 * the numbers; this proves the pixels. Run it after touching anything in
 * `src/render/`.
 *
 * Needs a Chrome or Edge install. Set CHROME_PATH if it is somewhere unusual.
 */

import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { platform } from 'node:process';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const SEED = process.argv[2] ?? 'lastlight';
const OUT = '.shots';
const PORT = 5199;

const CHROME_CANDIDATES: Record<string, string[]> = {
  win32: [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ],
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ],
  linux: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
};

function findChrome(): string {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  for (const path of CHROME_CANDIDATES[platform] ?? []) {
    if (existsSync(path)) return path;
  }
  throw new Error(
    'No Chrome or Edge found. Install one, or set CHROME_PATH to the executable.',
  );
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const server = await createServer({ server: { port: PORT, strictPort: true }, logLevel: 'warn' });
await server.listen();

const browser = await puppeteer.launch({
  executablePath: findChrome(),
  headless: true,
  args: [
    // SwiftShader: a software GL that still compiles the real shaders, so this
    // works on a machine with no GPU and in CI.
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--disable-gpu-sandbox',
  ],
});

const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });

const problems: string[] = [];
page.on('console', (m) => {
  const type = m.type();
  if (type !== 'error' && type !== 'warn') return;
  // The missing favicon is not news. It reports as a bare "failed to load", so
  // the URL has to be checked rather than the message.
  if ((m.location()?.url ?? '').includes('favicon')) return;
  problems.push(`[${type}] ${m.text()}`);
});
page.on('pageerror', (e) => {
  problems.push(`[pageerror] ${e instanceof Error ? e.message : String(e)}`);
});

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const shoot = async (name: string, settleMs = 700): Promise<void> => {
  await wait(settleMs);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log(`  ${OUT}/${name}.png`);
};

/** Drives the game state directly. The debug handle is set up in main.ts. */
const pose = (fn: string): Promise<unknown> => page.evaluate(`(${fn})(window.game)`);

/** Right-drag across the canvas, to swing the camera. */
const orbit = async (pixels: number): Promise<void> => {
  const box = (await page.$('#game'))!;
  const { x, y, width, height } = (await box.boundingBox())!;
  const cx = x + width / 2;
  const cy = y + height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'right' });
  for (let i = 1; i <= 10; i++) await page.mouse.move(cx + (pixels * i) / 10, cy);
  await page.mouse.up({ button: 'right' });
};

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

// Menu -> creator -> run.
await page.waitForSelector('#next');
await page.type('#seed', SEED);
await page.click('#next');
await page.waitForSelector('[data-act="begin"]', { visible: true });
await wait(800);
await page.click('[data-act="begin"]');
await page.waitForFunction('!!window.game', { timeout: 15000 });
await wait(1500);

console.log(`\nseed "${SEED}"`);
await shoot('01-day-base');

// Zoomed out: the survey camera, where the sky and horizon are visible.
await scroll(6);
await shoot('02-day-wide');
await scroll(-5);

// Stand in the nearest house, so the roof fade is on.
await pose(`(g) => {
  const U = 32;
  const b = g.buildings.filter((x) => !x.isBase).sort((a, c) =>
    Math.hypot(a.x - g.base.pos.x / U, a.y - g.base.pos.y / U) -
    Math.hypot(c.x - g.base.pos.x / U, c.y - g.base.pos.y / U))[0];
  g.player.pos.x = (b.x + b.w / 2) * U;
  g.player.pos.y = (b.y + b.h / 2) * U;
}`);
await shoot('03-inside-house');

await pose(`(g) => { g.player.pos.y += 32 * 7; }`);
await shoot('04-outside-house');

// Swung round: proves the orbit, and that every wall of a revealed house fades
// rather than only the one that used to face the camera.
await orbit(420);
await shoot('05-rotated');

// C re-centres. Waited on rather than slept through: the yaw eases over a
// fraction of a second, and software rendering here can take most of a second
// per frame, so any fixed sleep is a coin toss.
await page.keyboard.press('KeyC');
try {
  await page.waitForFunction('Math.abs(window.renderer.viewYaw) < 0.01', {
    timeout: 20000,
    polling: 250,
  });
} catch {
  const yaw = await page.evaluate('window.renderer.viewYaw');
  problems.push(`[camera] C left the yaw at ${Number(yaw).toFixed(3)}, expected 0`);
}

await pose(`(g) => {
  g.phase = 'apocalypse';
  g.prepRemaining = 0;
  g.dayProgress = 0.62;
}`);
await shoot('06-dusk');

// Deep night, several nights in (so the ash palette is up), wall breached.
await pose(`(g) => {
  g.dayProgress = 0.85;
  g.nightsSurvived = 3;
  g.player.pos.x = g.base.pos.x;
  g.player.pos.y = g.base.pos.y;
  g.base.wallHp = 0;
}`);
await shoot('07-night-breach');

// Dawn, wall reinforced: plates and kerb should be showing.
await pose(`(g) => {
  g.dayProgress = 0.07;
  g.nightsSurvived = 0;
  g.base.wallLevel = 4;
  g.base.wallHp = g.base.wallMaxHp;
}`);
await shoot('08-dawn-base');

// Freeze a close perimeter fight at the readable middle of every attack. This
// covers the player bash, all three enemy effects, and guard species attacks.
await pose(`(g) => {
  const center = { x: g.base.pos.x + 250, y: g.base.pos.y };
  const kinds = [
    { id: 'zombie', name: 'Zombie', blurb: '', hp: 30, speed: 42, damage: 9, aggroTiles: 7, weight: 3, siege: false, color: '#7fa05a' },
    { id: 'parasite', name: 'Parasite', blurb: '', hp: 14, speed: 96, damage: 6, aggroTiles: 12, weight: 2, siege: false, color: '#c76fd0' },
    { id: 'robot', name: 'Robot', blurb: '', hp: 55, speed: 52, damage: 16, aggroTiles: 4, weight: 1, siege: true, color: '#8fb6d6' },
  ];
  g.phase = 'over';
  g.dayProgress = 0.35;
  g.player.pos.x = center.x;
  g.player.pos.y = center.y;
  g.player.facing.x = -1;
  g.player.facing.y = 0;
  g.threats = kinds.map((kind, i) => ({
    id: 9000 + i,
    kind,
    pos: { x: center.x - 88, y: center.y + (i - 1) * 42 },
    hp: kind.hp,
    attackTimer: 0.55,
    hurtTimer: i === 0 ? 0.12 : 0,
  }));
  const bodies = ['human', 'cat', 'fairy', 'dragon'];
  const survivorIds = [9100, 9101, 9102, 9105];
  const survivorOffsets = [-42, 0, 42, 70];
  g.survivors.slice(0, 4).forEach((s, i) => {
    s.id = survivorIds[i];
    s.appearance.kind = bodies[i];
    s.status = 'home';
    s.job = 'guard';
    s.pos.x = center.x - 35;
    s.pos.y = center.y + survivorOffsets[i];
  });
}`);
await wait(250);
await pose(`(g) => {
  g.player.attackTimer = 0.2;
  g.threats.forEach((t) => {
    t.pos.x += 27;
    t.attackTimer = 0.55;
  });
}`);
await scroll(-2);
await shoot('09-combat-feedback');
const combatDrawCalls = await page.evaluate('window.renderer.drawCalls');
console.log(`  combat draw calls: ${combatDrawCalls}`);

// Removing a live threat should leave its render model behind long enough to
// topple instead of popping out on the damage frame.
await pose(`(g) => {
  g.threats = g.threats.filter((t) => t.id !== 9000);
}`);
await shoot('09b-threat-death', 220);

// The HUD's debug skip, driven through the real button: it should stock the
// store, walk a crew into the yard and drop the run into the apocalypse. Also
// the cleanest look at the compound — gate, rails and berm all face the way a
// built perimeter should.
await scroll(1);
await pose(`(g) => {
  g.phase = 'prep';
  g.prepRemaining = 90;
  g.threats = [];
  g.store.food = 0;
  g.store.scrap = 0;
  g.store.meds = 0;
  g.player.pos.x = g.base.pos.x + 110;
  g.player.pos.y = g.base.pos.y + 30;
  g.survivors.forEach((s) => { s.status = 'waiting'; });
}`);
await page.click('#debug-advance-btn');
// Long enough for the new crew to walk out from under the watchtower to the
// spots they hold inside the perimeter.
await wait(2600);
const debugState = (await page.evaluate(`(() => {
  const g = window.game;
  return {
    phase: g.phase,
    home: g.survivors.filter((s) => s.status === 'home').length,
    scrap: g.store.scrap,
  };
})()`)) as { phase: string; home: number; scrap: number };
if (debugState.phase !== 'apocalypse' || debugState.home < 3 || debugState.scrap < 1) {
  problems.push(`[debug-skip] ${JSON.stringify(debugState)}`);
}
await shoot('10-debug-skip');

await browser.close();
await server.close();

if (problems.length > 0) {
  console.error(`\n${problems.length} console problem(s):\n${problems.join('\n')}`);
  process.exit(1);
}
console.log('\nno console errors');
