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

// A daylight survey catches the generated world, terrain, foliage, structures,
// shadows, sky and HUD in one readable frame.
await scroll(6);
await shoot('01-day-overview');
await scroll(-7);

// A close night fight covers the alternate palette, breached perimeter, player
// bash, every enemy model/effect, and the guard attacks for all avatar bodies.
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
  g.player.pos.x = center.x + 130;
  g.player.pos.y = center.y;
  g.player.facing.x = -1;
  g.player.facing.y = 0;
  g.threats = kinds.map((kind, i) => ({
    id: 9000 + i,
    kind,
    pos: { x: center.x - 75, y: center.y + (i - 1) * 100 },
    hp: kind.hp,
    attackTimer: 1 + kind.attackWindup * 0.5,
    attackPending: true,
    attackTargetKind: 'player',
    attackTargetId: null,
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
  g.player.attackTimer = 0.2;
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

await browser.close();
await server.close();

if (problems.length > 0) {
  console.error(`\n${problems.length} console problem(s):\n${problems.join('\n')}`);
  process.exit(1);
}
console.log('\nno console errors');
