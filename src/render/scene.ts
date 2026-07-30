import * as THREE from 'three';
import { clamp, type Vec } from '../core/math';
import { CONFIG, NIGHT_START } from '../game/config';
import type { Container, GameState, ResourceId } from '../game/types';
import { animateAvatar, buildAvatar, disposeAvatar, type Avatar } from './avatar';
import { buildVillage, type Village } from './buildings';
import { buildCompound, type Compound } from './compound';
import { buildFlora, type Flora } from './flora';
import { box, mergeParts } from './geo';
import { paletteFor, sampleSky, shade, type SkySample } from './palette';
import { buildProps, type Props } from './props';
import { Sky } from './sky';
import { Terrain } from './terrain';
import { buildThreatModel, type ThreatModel } from './threatModel';

/** Game logic is in pixels; the scene is in tiles. */
const U = CONFIG.tile;

/** Radians of camera yaw per pixel of right-drag. */
const ORBIT_SENSITIVITY = 0.0042;

const RESOURCE_COLORS: Record<ResourceId, string> = {
  food: '#8fd06f',
  scrap: '#c8a24a',
  meds: '#e06f8a',
};

interface Tracked<T> {
  model: T;
  phase: number;
  last: Vec;
}

/**
 * Draws the world. Owns the sky, the terrain, the planting, the buildings and
 * the props; the simulation knows about none of it.
 *
 * The one contract with the landscape: every entity's `y` comes from
 * `terrain.heightAt`. Positions in x and z are still whatever the flat
 * simulation says they are.
 */
export class SceneRenderer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;

  private sun: THREE.DirectionalLight;
  private ambient: THREE.HemisphereLight;
  private lamp: THREE.PointLight;
  private beacon: THREE.PointLight;
  private interior: THREE.PointLight;
  private fog: THREE.FogExp2;
  private sky = new Sky();

  private worldGroup = new THREE.Group();
  private terrain: Terrain | null = null;
  private flora: Flora | null = null;
  private village: Village | null = null;
  private compound: Compound | null = null;
  private props: Props | null = null;

  private containerMeshes = new Map<number, THREE.Mesh>();
  private crateGeometry = new Map<ResourceId, THREE.BufferGeometry>();
  private crateMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.85,
    metalness: 0,
  });
  private searchedMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    color: '#5a564e',
    roughness: 1,
    metalness: 0,
  });

  private avatars = new Map<number, Tracked<Avatar>>();
  private threats = new Map<number, Tracked<ThreatModel>>();
  private player: Tracked<Avatar> | null = null;

  private builtFor: GameState | null = null;
  private zoom = 1;
  /** Camera yaw, driven by right-drag. Read by `main.ts` to steer movement. */
  private yaw = 0;
  /** Where the yaw is easing to after a reset, or null while free. */
  private yawGoal: number | null = null;
  private skySample: SkySample = sampleSky(0.35, 0);
  private sunDir = new THREE.Vector3(0, 1, 0);
  /** Wall clock, not game time: wind should not speed up at ×16. */
  private startedAt = performance.now();
  private lastFrame = performance.now();

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    // PCFSoftShadowMap is deprecated in this version of three and silently
    // falls back to this anyway. Softness comes from the map size and the tight
    // shadow camera instead.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Untone-mapped Lambert was why noon looked like plastic. This is the
    // cheapest single improvement in the whole renderer.
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;

    this.camera = new THREE.PerspectiveCamera(50, 1, 0.5, 400);

    this.fog = new THREE.FogExp2('#a9cbe8', 0.014);
    this.scene.fog = this.fog;
    this.scene.add(this.sky.mesh);

    this.ambient = new THREE.HemisphereLight('#cfe3ff', '#2d3a2c', 0.9);
    this.scene.add(this.ambient);

    this.sun = new THREE.DirectionalLight('#fff2d6', 1.8);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.03;
    const cam = this.sun.shadow.camera;
    cam.left = -15;
    cam.right = 15;
    cam.top = 15;
    cam.bottom = -15;
    cam.near = 1;
    cam.far = 80;
    this.scene.add(this.sun, this.sun.target);

    this.lamp = new THREE.PointLight('#ffd9a0', 0, 9, 2);
    this.scene.add(this.lamp);

    this.beacon = new THREE.PointLight('#9fd4ff', 0, 16, 2);
    this.scene.add(this.beacon);

    this.interior = new THREE.PointLight('#ffdcae', 0, 7, 2);
    this.scene.add(this.interior);

    this.scene.add(this.worldGroup);

    this.resize();
    window.addEventListener('resize', () => this.resize());
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoom = clamp(this.zoom + Math.sign(e.deltaY) * 0.12, 0.55, 2.2);
      },
      { passive: false },
    );
    this.bindOrbit(canvas);
  }

  /** Hold the right mouse button and drag to swing the camera around. */
  private bindOrbit(canvas: HTMLCanvasElement): void {
    let dragging = false;
    let lastX = 0;

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 2) return;
      e.preventDefault();
      dragging = true;
      lastX = e.clientX;
      this.yawGoal = null;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      this.yaw += (e.clientX - lastX) * ORBIT_SENSITIVITY;
      lastX = e.clientX;
    });
    const stop = (e: PointerEvent): void => {
      if (!dragging) return;
      dragging = false;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    };
    canvas.addEventListener('pointerup', stop);
    canvas.addEventListener('pointercancel', stop);
  }

  /** Where the camera is looking, so movement can be made screen-relative. */
  get viewYaw(): number {
    return this.yaw;
  }

  /**
   * Swings the view back to north. Eases rather than snapping, and picks the
   * nearest whole turn, so a camera spun three times round comes back the short
   * way instead of unwinding all of it.
   */
  resetView(): void {
    this.yawGoal = Math.round(this.yaw / (Math.PI * 2)) * Math.PI * 2;
  }

  resize(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  draw(state: GameState): void {
    if (this.builtFor !== state) this.buildWorld(state);

    const now = performance.now();
    const dt = Math.min((now - this.lastFrame) / 1000, 0.1);
    this.lastFrame = now;
    const elapsed = (now - this.startedAt) / 1000;

    this.updateLighting(state);
    this.syncPlayer(state);
    this.syncSurvivors(state);
    this.syncThreats(state);
    this.syncContainers(state);

    this.flora?.update(elapsed);
    this.terrain?.tick(elapsed);
    this.props?.update(this.skySample.darkness);
    this.compound?.update(
      state.base.wallLevel,
      state.base.wallHp,
      state.base.wallMaxHp,
      this.skySample.darkness,
    );
    this.village?.update(state.player.pos.x / U, state.player.pos.y / U, dt);
    this.updateInteriorLight(dt);
    this.updateCamera(state, dt);
    this.sky.update(this.skySample, this.sunDir, elapsed);

    this.renderer.render(this.scene, this.camera);
  }

  // ---------------------------------------------------------------- static world

  private buildWorld(state: GameState): void {
    this.clearWorld();

    const palette = paletteFor(state.setup.locationId);
    const baseX = state.base.pos.x / U;
    const baseZ = state.base.pos.y / U;

    const terrain = new Terrain({
      tiles: state.tiles,
      buildings: state.buildings,
      baseX,
      baseZ,
      seed: state.setup.seed,
      palette,
    });
    this.terrain = terrain;
    this.worldGroup.add(terrain.mesh);
    if (terrain.water) this.worldGroup.add(terrain.water);

    this.flora = buildFlora({
      tiles: state.tiles,
      seed: state.setup.seed,
      palette,
      terrain,
      baseX,
      baseZ,
    });
    this.worldGroup.add(this.flora.group);

    this.village = buildVillage({
      buildings: state.buildings,
      containers: state.containers,
      seed: state.setup.seed,
      palette,
      terrain,
    });
    this.worldGroup.add(this.village.group);

    this.compound = buildCompound({
      baseX,
      baseZ,
      tiles: state.tiles,
      seed: state.setup.seed,
      palette,
      terrain,
    });
    this.worldGroup.add(this.compound.group);

    this.props = buildProps({
      tiles: state.tiles,
      seed: state.setup.seed,
      palette,
      terrain,
      baseX,
      baseZ,
    });
    this.worldGroup.add(this.props.group);

    // Loot crates, one geometry per resource so the band colour reads at range.
    for (const kind of ['food', 'scrap', 'meds'] as ResourceId[]) {
      this.crateGeometry.set(kind, buildCrate(RESOURCE_COLORS[kind]));
    }

    // Distant ground so the map edge fades into haze rather than showing sky.
    const backdrop = new THREE.Mesh(
      new THREE.PlaneGeometry(600, 600),
      new THREE.MeshStandardMaterial({ color: shade(palette.ground.grassA, -0.18), roughness: 1 }),
    );
    backdrop.rotation.x = -Math.PI / 2;
    backdrop.position.set(CONFIG.mapW / 2, -2.6, CONFIG.mapH / 2);
    this.worldGroup.add(backdrop);

    this.builtFor = state;
  }

  private clearWorld(): void {
    this.flora?.dispose();
    this.village?.dispose();
    this.compound?.dispose();
    this.props?.dispose();
    this.terrain?.dispose();
    this.flora = null;
    this.village = null;
    this.compound = null;
    this.props = null;
    this.terrain = null;

    for (const geo of this.crateGeometry.values()) geo.dispose();
    this.crateGeometry.clear();

    for (const child of [...this.worldGroup.children]) {
      this.worldGroup.remove(child);
      child.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        obj.geometry.dispose();
        const m = obj.material;
        if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
        else if (m !== this.crateMaterial && m !== this.searchedMaterial) m.dispose();
      });
    }
    for (const t of this.avatars.values()) {
      this.scene.remove(t.model.root);
      disposeAvatar(t.model);
    }
    this.avatars.clear();
    for (const t of this.threats.values()) this.scene.remove(t.model.root);
    this.threats.clear();
    this.containerMeshes.clear();
    if (this.player) {
      this.scene.remove(this.player.model.root);
      disposeAvatar(this.player.model);
      this.player = null;
    }
  }

  // ---------------------------------------------------------------- dynamic

  private groundAt(pos: Vec): number {
    return this.terrain?.heightAt(pos.x / U, pos.y / U) ?? 0;
  }

  private syncPlayer(state: GameState): void {
    if (!this.player) {
      const avatar = buildAvatar(state.setup.appearance);
      this.scene.add(avatar.root);
      this.player = { model: avatar, phase: 0, last: { ...state.player.pos } };
    }
    const t = this.player;
    const step = this.advance(t, state.player.pos);
    t.model.root.position.set(
      state.player.pos.x / U,
      this.groundAt(state.player.pos),
      state.player.pos.y / U,
    );
    t.model.root.rotation.y = Math.atan2(state.player.facing.x, state.player.facing.y);
    animateAvatar(t.model, t.phase, step.moving);
  }

  private syncSurvivors(state: GameState): void {
    const alive = new Set<number>();
    for (const s of state.survivors) {
      alive.add(s.id);
      let tracked = this.avatars.get(s.id);
      if (!tracked) {
        const avatar = buildAvatar(s.appearance);
        this.scene.add(avatar.root);
        tracked = { model: avatar, phase: 0, last: { ...s.pos } };
        this.avatars.set(s.id, tracked);
      }
      const step = this.advance(tracked, s.pos);
      tracked.model.root.position.set(s.pos.x / U, this.groundAt(s.pos), s.pos.y / U);
      if (step.moving) tracked.model.root.rotation.y = Math.atan2(step.dx, step.dy);
      animateAvatar(tracked.model, tracked.phase, step.moving);
    }
    for (const [id, tracked] of [...this.avatars]) {
      if (alive.has(id)) continue;
      this.scene.remove(tracked.model.root);
      disposeAvatar(tracked.model);
      this.avatars.delete(id);
    }
  }

  private syncThreats(state: GameState): void {
    const alive = new Set<number>();
    for (const th of state.threats) {
      alive.add(th.id);
      let tracked = this.threats.get(th.id);
      if (!tracked) {
        const model = buildThreatModel(th.kind.id, th.kind.color);
        this.scene.add(model.root);
        tracked = { model, phase: 0, last: { ...th.pos } };
        this.threats.set(th.id, tracked);
      }
      const step = this.advance(tracked, th.pos);
      tracked.model.root.position.set(th.pos.x / U, this.groundAt(th.pos), th.pos.y / U);
      if (step.moving) tracked.model.root.rotation.y = Math.atan2(step.dx, step.dy);
      tracked.model.update(tracked.phase, step.moving);
      tracked.model.setHurt(th.hurtTimer > 0);
    }
    for (const [id, tracked] of [...this.threats]) {
      if (alive.has(id)) continue;
      this.scene.remove(tracked.model.root);
      this.threats.delete(id);
    }
  }

  private syncContainers(state: GameState): void {
    for (const c of state.containers) {
      let mesh = this.containerMeshes.get(c.id);
      if (!mesh) {
        const geometry = this.crateGeometry.get(c.kind);
        if (!geometry) continue;
        mesh = new THREE.Mesh(geometry, this.crateMaterial);
        mesh.position.set(c.pos.x / U, this.groundAt(c.pos), c.pos.y / U);
        mesh.rotation.y = (c.id * 2.399) % Math.PI;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.containerMeshes.set(c.id, mesh);
        this.worldGroup.add(mesh);
      }
      this.applySearched(mesh, c);
    }
  }

  private applySearched(mesh: THREE.Mesh, c: Container): void {
    const wanted = c.searched ? this.searchedMaterial : this.crateMaterial;
    if (mesh.material !== wanted) mesh.material = wanted;
    // A looted crate is tipped over and emptied.
    mesh.scale.y = c.searched ? 0.55 : 1;
    mesh.rotation.z = c.searched ? 0.22 : 0;
  }

  // ---------------------------------------------------------------- camera & light

  /** Advances the walk cycle and reports the step taken since the last frame. */
  private advance(tracked: Tracked<unknown>, pos: Vec): { moving: boolean; dx: number; dy: number } {
    const dx = pos.x - tracked.last.x;
    const dy = pos.y - tracked.last.y;
    const d = Math.hypot(dx, dy);
    tracked.last = { x: pos.x, y: pos.y };
    const moving = d > 0.4;
    if (moving) tracked.phase += d * 0.35;
    return { moving, dx, dy };
  }

  private updateCamera(state: GameState, dt: number): void {
    const px = state.player.pos.x / U;
    const pz = state.player.pos.y / U;
    const ground = this.groundAt(state.player.pos);
    const z = this.zoom;

    // Playing framing is unchanged at normal zoom. Past that the camera pulls
    // back faster than it rises, dropping the pitch until the horizon and the
    // sky come into frame — zooming out becomes surveying the landscape rather
    // than just seeing more floor. Characters can hide behind a roof up there,
    // which is why it only happens when you deliberately zoom all the way out.
    // Eased per second, not per frame: a fixed fraction per frame makes the
    // swing-back snap on a fast machine and crawl on a slow one.
    if (this.yawGoal !== null) {
      this.yaw += (this.yawGoal - this.yaw) * Math.min(1, dt * 9);
      if (Math.abs(this.yawGoal - this.yaw) < 0.002) {
        this.yaw = this.yawGoal;
        this.yawGoal = null;
      }
    }

    const survey = clamp((z - 1.3) / 0.9, 0, 1);
    const height = (13 - 6.6 * survey) * z;
    const back = (10 + 9 * survey) * z;

    // Yaw 0 puts the camera on +Z, which is exactly where it used to be fixed.
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    this.camera.position.set(px + sin * back, ground + height, pz + cos * back);
    this.camera.lookAt(px - sin * 1.2, ground + 0.9 + survey * 2.6, pz - cos * 1.2);
    this.sky.follow(this.camera.position.x, this.camera.position.y, this.camera.position.z);
  }

  private updateInteriorLight(dt: number): void {
    const target = this.village?.revealed ?? null;
    if (target) {
      this.interior.position.copy(target);
      this.interior.intensity += (6 - this.interior.intensity) * Math.min(1, dt * 9);
    } else {
      this.interior.intensity += (0 - this.interior.intensity) * Math.min(1, dt * 12);
    }
  }

  private updateLighting(state: GameState): void {
    const t = state.phase === 'prep' ? 0.35 : state.dayProgress;
    // The world sours as the nights stack up.
    const ash = clamp((state.nightsSurvived - 2) / 7, 0, 0.7);
    const sample = sampleSky(t, ash, this.skySample);
    const darkness = sample.darkness;

    const px = state.player.pos.x / U;
    const pz = state.player.pos.y / U;
    const ground = this.groundAt(state.player.pos);

    // The sun goes all the way round, so at night it is genuinely below the
    // horizon and the sky shader can put the moon opposite it.
    const angle =
      t < NIGHT_START
        ? Math.PI * (t / NIGHT_START)
        : Math.PI + Math.PI * ((t - NIGHT_START) / (1 - NIGHT_START));
    this.sunDir.set(Math.cos(angle), Math.sin(angle), -0.35).normalize();

    this.sun.position.set(px + this.sunDir.x * 30, ground + this.sunDir.y * 30 + 4, pz + this.sunDir.z * 30);
    this.sun.target.position.set(px, ground, pz);
    this.sun.color.copy(sample.sun);
    this.sun.intensity = sample.sunIntensity;

    this.ambient.color.copy(sample.hemiSky);
    this.ambient.groundColor.copy(sample.hemiGround);
    this.ambient.intensity = sample.hemiIntensity;

    this.renderer.toneMappingExposure = sample.exposure;

    // Fog takes the horizon's hue but not its saturation: dusk's orange at full
    // strength turns the whole map into one brown wash.
    this.fog.color.copy(sample.horizon);
    const hsl = { h: 0, s: 0, l: 0 };
    this.fog.color.getHSL(hsl);
    this.fog.color.setHSL(hsl.h, hsl.s * 0.55, hsl.l);
    this.fog.density = 0.008 + darkness * 0.03;

    this.lamp.position.set(px, ground + 1.8, pz);
    this.lamp.intensity = darkness * 26;

    const base = state.base.pos;
    this.beacon.position.set(base.x / U, this.groundAt(base) + 2.4, base.y / U);
    this.beacon.intensity = darkness * 16;
  }
}

/** A slatted crate with a coloured band, so loot type reads from the camera. */
function buildCrate(color: string): THREE.BufferGeometry {
  const wood = '#8a6b45';
  return mergeParts([
    box(0.56, 0.44, 0.56, wood, 0, 0.22, 0),
    box(0.6, 0.07, 0.6, shade(wood, 0.16), 0, 0.12, 0),
    box(0.6, 0.07, 0.6, shade(wood, 0.16), 0, 0.35, 0),
    box(0.58, 0.06, 0.58, color, 0, 0.45, 0),
    box(0.1, 0.46, 0.1, shade(wood, -0.2), 0.27, 0.22, 0.27),
    box(0.1, 0.46, 0.1, shade(wood, -0.2), -0.27, 0.22, 0.27),
    box(0.1, 0.46, 0.1, shade(wood, -0.2), 0.27, 0.22, -0.27),
    box(0.1, 0.46, 0.1, shade(wood, -0.2), -0.27, 0.22, -0.27),
  ]);
}
