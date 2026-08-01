/**
 * Shared scaffolding for the two tools that render the game in a real GL
 * context: `shots.ts` (the game itself) and `poses.ts` (the rig contact sheets).
 *
 * The console trap is the important part. SwiftShader compiles the real
 * shaders, so a shader that will not build shows up here and nowhere else —
 * neither `tsc` nor `smoke` can see it.
 */

import { existsSync } from 'node:fs';
import { platform } from 'node:process';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { createServer, type ViteDevServer } from 'vite';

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

export function findChrome(): string {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  for (const path of CHROME_CANDIDATES[platform] ?? []) {
    if (existsSync(path)) return path;
  }
  throw new Error(
    'No Chrome or Edge found. Install one, or set CHROME_PATH to the executable.',
  );
}

export interface Harness {
  page: Page;
  browser: Browser;
  server: ViteDevServer;
  /** Anything the browser logged as a warning or error, in order. */
  problems: string[];
  wait(ms: number): Promise<void>;
  /** Closes the browser and the dev server, then exits non-zero on problems. */
  finish(): Promise<void>;
}

export interface HarnessOptions {
  port: number;
  width?: number;
  height?: number;
  /** Console text to treat as noise rather than a problem. */
  ignore?: string[];
  /** Optional app server used by Vite's HTTP/WebSocket proxy. */
  proxyTarget?: string;
  /** Cleanup owned by the caller, run after browser and Vite close. */
  afterClose?: () => Promise<void>;
}

export async function startHarness({
  port,
  width = 1440,
  height = 900,
  ignore = [],
  proxyTarget,
  afterClose,
}: HarnessOptions): Promise<Harness> {
  const server = await createServer({
    // Harnesses provide their complete server config. Loading vite.config.ts
    // here would leak the normal dev proxy into the standalone pose capture.
    configFile: false,
    server: {
      port,
      strictPort: true,
      proxy: proxyTarget
        ? {
            '/api': proxyTarget,
            '/ws': { target: proxyTarget.replace(/^http/, 'ws'), ws: true },
          }
        : {},
    },
    logLevel: 'warn',
  });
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
  await page.setViewport({ width, height });

  const problems: string[] = [];
  page.on('console', (m) => {
    const type = m.type();
    if (type !== 'error' && type !== 'warn') return;
    // The missing favicon is not news. It reports as a bare "failed to load", so
    // the URL has to be checked rather than the message.
    if ((m.location()?.url ?? '').includes('favicon')) return;
    const text = m.text();
    if (ignore.some((needle) => text.includes(needle))) return;
    problems.push(`[${type}] ${text}`);
  });
  page.on('pageerror', (e) => {
    problems.push(`[pageerror] ${e instanceof Error ? e.message : String(e)}`);
  });

  return {
    page,
    browser,
    server,
    problems,
    wait: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    async finish() {
      await browser.close();
      await server.close();
      await afterClose?.();
      if (problems.length > 0) {
        console.error(`\n${problems.length} console problem(s):\n${problems.join('\n')}`);
        process.exit(1);
      }
      console.log('\nno console errors');
    },
  };
}
