import * as THREE from 'three';
import { defaultAppearance, type Appearance } from './render/appearance';
import { animateAvatar, buildAvatar, disposeAvatar, type Avatar } from './render/avatar';
import {
  buildThreatModel,
  disposeThreatModel,
  type ThreatAnimation,
} from './render/threatModel';

/**
 * Live animation debugger and deterministic contact sheets. The main-menu
 * `Animation debug` wall is the primary place to judge motion. `npm run poses`
 * captures the same current builders at fixed phases for review and CI.
 *
 * Every body and threat model, posed across the phases of one action, in a
 * grid. This is the only check that shows whether an animation actually reads —
 * `smoke` proves the numbers and `shots` proves the world, but neither one can
 * tell you that an attack has no windup.
 *
 * It works because `AvatarAnimation` is a pure pose-parameter struct: nothing
 * inside `animateAvatar` reads a clock, so a cell is a deterministic function of
 * its phase and there is no timing flake to fight.
 *
 * `ANIMATION.md` in the repo root is the design doc this tool serves.
 */

const COLS = 7;
const CELL_W = 200;
const CELL_H = 250;
const LABEL_W = 96;
const HEADER_H = 26;
const DEBUG_CELL_W = 220;
const DEBUG_CELL_H = 235;
const DEBUG_COLS = 4;

interface Subject {
  label: string;
  root: THREE.Object3D;
  update(animation: ThreatAnimation): void;
  dispose(): void;
}

// --------------------------------------------------------------- what to pose

/** Fixed looks, chosen so one sheet exercises hair, wings, patterns and extras. */
function look(kind: Appearance['kind'], extra: Partial<Appearance>): Appearance {
  return { ...defaultAppearance(), kind, ...extra };
}

const BODIES: { label: string; appearance: Appearance }[] = [
  { label: 'human', appearance: look('human', { hair: 'ponytail', accessory: 'backpack' }) },
  {
    label: 'cat',
    appearance: look('cat', {
      skin: '#e8b96f',
      pattern: 'tabby',
      wings: 'feather',
      accessory: 'scarf',
    }),
  },
  {
    label: 'fairy',
    appearance: look('fairy', { hair: 'curly', wings: 'butterfly', accessory: 'glasses' }),
  },
  {
    label: 'dragon',
    appearance: look('dragon', { skin: '#7fc8a0', pattern: 'spots', wings: 'bat', accessory: 'cap' }),
  },
];

/**
 * The extremes of the creator's sliders. Non-uniform root scale combined with
 * limb rotation is exactly where a skinning rebuild can go subtly wrong, so it
 * gets its own sheet rather than being trusted to the default 1.0 body.
 */
const SCALES: [number, number][] = [
  [1, 1],
  [1.18, 0.82],
  [0.82, 1.25],
  [1.18, 1.25],
];

const THREATS: { label: string; kind: string; color: string }[] = [
  { label: 'zombie', kind: 'zombie', color: '#7fa05a' },
  { label: 'parasite', kind: 'parasite', color: '#c76fd0' },
  { label: 'robot', kind: 'robot', color: '#8fb6d6' },
];

function avatarSubject(label: string, appearance: Appearance): Subject {
  const avatar: Avatar = buildAvatar(appearance);
  return {
    label,
    root: avatar.root,
    update: (a) => animateAvatar(avatar, a),
    dispose: () => disposeAvatar(avatar),
  };
}

function buildSet(set: string): Subject[] {
  if (set === 'scales') {
    return SCALES.map(([height, build]) =>
      avatarSubject(
        `h${height.toFixed(2)} b${build.toFixed(2)}`,
        look('human', { hair: 'short', height, build }),
      ),
    );
  }
  if (set === 'threats') {
    return THREATS.map((t) => {
      const model = buildThreatModel(t.kind, t.color);
      return {
        label: t.label,
        root: model.root,
        update: (a: ThreatAnimation) => {
          // The renderer drives the white hit flash and the stagger pose from
          // the same hurt timer, so the sheet does too — which is what puts the
          // avatar's vertex-colour tint path under a screenshot.
          model.setHurt(a.hurtAmount > 0);
          model.update(a);
        },
        dispose: () => disposeThreatModel(model),
      };
    });
  }
  return BODIES.map((b) => avatarSubject(b.label, b.appearance));
}

// ------------------------------------------------------------------- actions

const TAU = Math.PI * 2;

const REST: ThreatAnimation = {
  walkPhase: 0,
  moveWeight: 0,
  motionTime: 0,
  idleTime: 0,
  attackProgress: null,
  searchProgress: null,
  workProgress: null,
  hurtAmount: 0,
  deathProgress: null,
};

interface Action {
  /** True when the last column should not repeat the first: a looping cycle. */
  wraps: boolean;
  frame(t: number): ThreatAnimation;
}

const ACTIONS: Record<string, Action> = {
  // The idle clip's period is 4.65s (`IDLE_RATE` in `avatar.ts`), so this is one
  // full loop of it; `motionTime` drives the procedural wing beat alongside.
  idle: { wraps: true, frame: (t) => ({ ...REST, idleTime: t * 4.65, motionTime: t * 4.6 }) },
  walk: {
    wraps: true,
    frame: (t) => ({
      ...REST,
      moveWeight: 1,
      walkPhase: t * TAU,
      motionTime: t * 2,
      idleTime: t * 2,
    }),
  },
  attack: { wraps: false, frame: (t) => ({ ...REST, attackProgress: t }) },
  die: { wraps: false, frame: (t) => ({ ...REST, deathProgress: t }) },
  search: { wraps: false, frame: (t) => ({ ...REST, searchProgress: t }) },
  work: { wraps: false, frame: (t) => ({ ...REST, workProgress: t }) },
  hurt: { wraps: false, frame: (t) => ({ ...REST, hurtAmount: t }) },
};

interface Sheet {
  name: string;
  set: string;
  action: string;
}

const SHEETS: Sheet[] = [
  ...['idle', 'walk', 'attack', 'search', 'work', 'hurt', 'die'].map((action) => ({
    name: `bodies-${action}`,
    set: 'bodies',
    action,
  })),
  ...['walk', 'attack'].map((action) => ({
    name: `scales-${action}`,
    set: 'scales',
    action,
  })),
  ...['walk', 'attack', 'hurt'].map((action) => ({
    name: `threats-${action}`,
    set: 'threats',
    action,
  })),
];

const DEBUG_ROWS: { set: 'bodies' | 'threats'; action: string }[] = [
  ...['idle', 'walk', 'attack', 'search', 'work', 'hurt', 'die'].map((action) => ({
    set: 'bodies' as const,
    action,
  })),
  ...['idle', 'walk', 'turn', 'attack', 'hurt', 'die'].map((action) => ({
    set: 'threats' as const,
    action,
  })),
];

// -------------------------------------------------------------------- staging

const debugMode = new URLSearchParams(window.location.search).has('debug');
const sourceFingerprint = new URLSearchParams(window.location.search).get('source');
const wrap = document.getElementById('sheet') as HTMLDivElement;
const contactCanvas = document.getElementById('grid') as HTMLCanvasElement;
const overviewCanvas = document.getElementById('overview-grid') as HTMLCanvasElement;
const canvas = debugMode ? overviewCanvas : contactCanvas;
const caption = document.getElementById('caption') as HTMLDivElement;

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(1);

const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight('#dfeaff', '#39414a', 1.15));
const key = new THREE.DirectionalLight('#fff4e0', 1.45);
key.position.set(2.5, 5, 3.5);
scene.add(key);
const rim = new THREE.DirectionalLight('#8fc0ff', 0.55);
rim.position.set(-3, 2, -3);
scene.add(rim);

const disc = new THREE.Mesh(
  new THREE.CylinderGeometry(0.7, 0.7, 0.03, 32),
  new THREE.MeshLambertMaterial({ color: '#333c45' }),
);
disc.position.y = -0.015;
scene.add(disc);

/**
 * One fixed camera for every cell, deliberately not fitted per subject: a cell
 * has to be comparable with the same cell in the last run, and a framing that
 * chases the model would hide the very change being looked for.
 */
const camera = new THREE.PerspectiveCamera(30, CELL_W / CELL_H, 0.1, 50);
camera.position.set(0, 1.35, 5.5);
camera.lookAt(0, 1.05, 0);

/** Three-quarter view: reads limb swing depth and silhouette at the same time. */
const VIEW_YAW = -0.95;

let current: { set: string; subjects: Subject[] } | null = null;

function subjectsFor(set: string): Subject[] {
  if (current && current.set === set) return current.subjects;
  if (current) {
    for (const s of current.subjects) {
      scene.remove(s.root);
      s.dispose();
    }
  }
  const subjects = buildSet(set);
  for (const s of subjects) {
    s.root.rotation.y = VIEW_YAW;
    s.root.visible = false;
    scene.add(s.root);
  }
  current = { set, subjects };
  return subjects;
}

function sheetByName(name: string): Sheet {
  const sheet = SHEETS.find((s) => s.name === name);
  if (!sheet) throw new Error(`unknown sheet "${name}"`);
  return sheet;
}

function layout(subjects: Subject[], sheet: Sheet): void {
  const rows = subjects.length;
  const width = COLS * CELL_W;
  const height = rows * CELL_H;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  renderer.setSize(width, height, false);
  wrap.style.width = `${LABEL_W + width}px`;
  wrap.style.height = `${HEADER_H + height}px`;

  const action = ACTIONS[sheet.action]!;
  const labels: string[] = [];
  for (let col = 0; col < COLS; col++) {
    const t = action.wraps ? col / COLS : col / (COLS - 1);
    labels.push(
      `<div class="col" style="left:${LABEL_W + col * CELL_W}px;width:${CELL_W}px">` +
        `${t.toFixed(2)}</div>`,
    );
  }
  subjects.forEach((s, row) => {
    labels.push(
      `<div class="row" style="top:${HEADER_H + row * CELL_H}px;height:${CELL_H}px">` +
        `${s.label}</div>`,
    );
  });
  wrap.querySelector('.labels')!.innerHTML = labels.join('');
  caption.textContent =
    `${sheet.name}  ·  columns are action phase t` +
    (sourceFingerprint ? `  ·  source ${sourceFingerprint}` : '');
}

function renderSheet(name: string): void {
  const sheet = sheetByName(name);
  const subjects = subjectsFor(sheet.set);
  const action = ACTIONS[sheet.action]!;
  layout(subjects, sheet);

  const rows = subjects.length;
  renderer.setScissorTest(true);
  subjects.forEach((subject, row) => {
    for (const other of subjects) other.root.visible = other === subject;
    for (let col = 0; col < COLS; col++) {
      const t = action.wraps ? col / COLS : col / (COLS - 1);
      subject.update(action.frame(t));
      // GL's origin is bottom-left; the grid reads top-down.
      const x = col * CELL_W;
      const y = (rows - 1 - row) * CELL_H;
      renderer.setViewport(x, y, CELL_W, CELL_H);
      renderer.setScissor(x, y, CELL_W, CELL_H);
      renderer.setClearColor(row % 2 === 0 ? '#161a1f' : '#1b2027', 1);
      renderer.render(scene, camera);
    }
  });
  for (const s of subjects) s.root.visible = true;
  renderer.setScissorTest(false);
}

// ---------------------------------------------------------- live debug wall

interface DebugCell {
  subject: Subject;
  set: 'bodies' | 'threats';
  action: string;
  row: number;
  x: number;
}

const DEBUG_DURATION: Record<string, number> = {
  idle: 4.65,
  walk: 1.15,
  attack: 1.6,
  search: 1.5,
  work: 1.3,
  hurt: 1.2,
  die: 2.4,
  turn: 2.4,
};

function startDebugOverview(): void {
  const debugShell = document.getElementById('debug-shell') as HTMLElement;
  const contactShell = document.getElementById('contact-shell') as HTMLElement;
  const overview = document.getElementById('overview') as HTMLElement;
  const labelsRoot = overview.querySelector('.debug-labels') as HTMLElement;
  const width = DEBUG_COLS * DEBUG_CELL_W;
  const height = DEBUG_ROWS.length * DEBUG_CELL_H;
  const cells: DebugCell[] = [];
  const labels: string[] = [];

  contactShell.hidden = true;
  debugShell.hidden = false;
  overview.style.width = `${width}px`;
  overview.style.height = `${height}px`;
  overviewCanvas.style.width = `${width}px`;
  overviewCanvas.style.height = `${height}px`;
  renderer.setSize(width, height, false);
  camera.aspect = DEBUG_CELL_W / DEBUG_CELL_H;
  camera.updateProjectionMatrix();

  DEBUG_ROWS.forEach((row, rowIndex) => {
    const subjects = buildSet(row.set);
    const xOffset = ((DEBUG_COLS - subjects.length) * DEBUG_CELL_W) / 2;
    subjects.forEach((subject, col) => {
      const x = xOffset + col * DEBUG_CELL_W;
      subject.root.rotation.y = VIEW_YAW;
      subject.root.visible = false;
      scene.add(subject.root);
      cells.push({ subject, set: row.set, action: row.action, row: rowIndex, x });
      labels.push(
        `<div class="debug-card-label" style="left:${x}px;` +
          `top:${rowIndex * DEBUG_CELL_H}px;width:${DEBUG_CELL_W}px">` +
          `<span>${subject.label}</span><b>${row.action}</b></div>`,
      );
    });
  });
  labelsRoot.innerHTML = labels.join('');

  let elapsed = 0;
  let previous = performance.now();
  let paused = false;
  let speed = 1;
  const pauseButton = document.getElementById('debug-pause') as HTMLButtonElement;
  const speedButtons = [
    ...document.querySelectorAll<HTMLButtonElement>('[data-debug-speed]'),
  ];

  const syncControls = (): void => {
    pauseButton.textContent = paused ? 'Play' : 'Pause';
    for (const button of speedButtons) {
      button.classList.toggle('active', Number(button.dataset.debugSpeed) === speed);
    }
  };

  pauseButton.addEventListener('click', () => {
    paused = !paused;
    syncControls();
  });
  for (const button of speedButtons) {
    button.addEventListener('click', () => {
      speed = Number(button.dataset.debugSpeed);
      paused = false;
      syncControls();
    });
  }
  document.getElementById('debug-restart')!.addEventListener('click', () => {
    elapsed = 0;
  });
  window.addEventListener('keydown', (event) => {
    if (event.code === 'Space') {
      event.preventDefault();
      paused = !paused;
      syncControls();
    } else if (event.code === 'KeyR') {
      elapsed = 0;
    } else if (event.code === 'Escape') {
      window.location.href = '/';
    }
  });

  const frame = (now: number): void => {
    const dt = Math.min((now - previous) / 1000, 0.05);
    previous = now;
    if (!paused) elapsed += dt * speed;

    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, width, height);
    renderer.setClearColor('#0e1116', 1);
    renderer.clear();
    renderer.setScissorTest(true);

    for (const cell of cells) {
      const duration = DEBUG_DURATION[cell.action] ?? 1.5;
      const t = (elapsed / duration) % 1;
      cell.subject.root.position.y = 0;
      cell.subject.root.rotation.set(0, VIEW_YAW, 0);

      if (cell.action === 'turn') {
        cell.subject.update(ACTIONS.walk!.frame(t));
        cell.subject.root.rotation.y = VIEW_YAW + Math.sin(t * TAU) * 0.95;
      } else if (cell.set === 'threats' && cell.action === 'die') {
        // Threat death is owned by SceneRenderer rather than ThreatModel, so
        // reproduce that root-level topple here instead of feeding a body clip.
        cell.subject.update({
          ...REST,
          idleTime: elapsed,
          motionTime: elapsed,
        });
        const fall = 1 - Math.pow(1 - t, 3);
        const sink = Math.max(0, (t - 0.55) / 0.45);
        cell.subject.root.rotation.z = fall * Math.PI * 0.48;
        cell.subject.root.position.y = -sink * sink * 0.28;
      } else {
        cell.subject.update(ACTIONS[cell.action]!.frame(t));
      }
      cell.subject.root.visible = true;

      const y = height - (cell.row + 1) * DEBUG_CELL_H;
      renderer.setViewport(cell.x, y, DEBUG_CELL_W, DEBUG_CELL_H);
      renderer.setScissor(cell.x, y, DEBUG_CELL_W, DEBUG_CELL_H);
      renderer.setClearColor(cell.row % 2 === 0 ? '#161a1f' : '#1b2027', 1);
      renderer.render(scene, camera);
      cell.subject.root.visible = false;
    }

    renderer.setScissorTest(false);
    requestAnimationFrame(frame);
  };

  syncControls();
  requestAnimationFrame(frame);
}

declare global {
  interface Window {
    poses: {
      sheets: Sheet[];
      render: typeof renderSheet;
    };
  }
}

window.poses = { sheets: SHEETS, render: renderSheet };
if (debugMode) startDebugOverview();
else renderSheet(SHEETS[0]!.name);
