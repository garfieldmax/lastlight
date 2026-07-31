/**
 * Rig contact sheets. `npm run poses`
 *
 * Drives `poses.html` through every sheet and writes a PNG per sheet to
 * `.shots/poses/`. **Then read the PNGs.** This exists so a pose can be judged,
 * and no automated check can tell you that an attack has no windup or that a
 * walk cycle skates. It fails the run on any browser console error, the same as
 * `shots`.
 *
 * Run it after touching `avatar.ts`, `threatModel.ts` or anything that poses
 * them. `ANIMATION.md` in the repo root is the design doc this tool serves.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { startHarness } from './browser';

const OUT = '.shots/poses';
const PORT = 5198;
const POSE_SOURCES = [
  'src/render/avatar.ts',
  'src/render/clips.ts',
  'src/render/threatModel.ts',
  'src/poses.ts',
  'poses.html',
] as const;

const sourceFingerprint = createHash('sha256')
  .update(POSE_SOURCES.map((path) => readFileSync(path)).join(''))
  .digest('hex')
  .slice(0, 12);

interface Sheet {
  name: string;
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const { page, wait, finish } = await startHarness({
  port: PORT,
  width: 1700,
  height: 1800,
});

await page.goto(
  `http://localhost:${PORT}/poses.html?source=${sourceFingerprint}`,
  { waitUntil: 'networkidle0' },
);
await page.waitForFunction('!!window.poses', { timeout: 15000 });

const sheets = (await page.evaluate('window.poses.sheets')) as Sheet[];
console.log(`\n${sheets.length} sheets`);

for (const sheet of sheets) {
  await page.evaluate(`window.poses.render(${JSON.stringify(sheet.name)})`);
  await wait(120);
  const element = await page.$('#contact-shell');
  if (!element) throw new Error('no #contact-shell element');
  await element.screenshot({ path: `${OUT}/${sheet.name}.png` });
  console.log(`  ${OUT}/${sheet.name}.png`);
}

writeFileSync(
  `${OUT}/manifest.json`,
  `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    sourceFingerprint,
    sources: POSE_SOURCES,
  }, null, 2)}\n`,
);

await finish();
