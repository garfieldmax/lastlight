import * as THREE from 'three';
import { clamp, type Vec } from '../core/math';
import { seedFromString } from '../core/rng';
import { CONFIG, NIGHT_START } from '../game/config';
import type { Container, GameState, Player, ResourceId, Threat } from '../game/types';
import { animateAvatar, buildAvatar, disposeAvatar, type Avatar } from './avatar';
import { IMPACT_T } from './clips';
import { buildVillage, type Village } from './buildings';
import { buildCompound, type Compound } from './compound';
import { buildFlora, type Flora } from './flora';
import { box, mergeParts } from './geo';
import { paletteFor, sampleSky, shade, type SkySample } from './palette';
import { buildProps, type Props } from './props';
import { Sky } from './sky';
import { Terrain } from './terrain';
import {
  buildThreatModel,
  disposeThreatModel,
  type ThreatModel,
} from './threatModel';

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
  moveWeight: number;
  lastAttackTimer: number;
  attackPhase: number | null;
  lastImpactSerial: number;
  jobKind: 'build' | 'forage' | null;
  jobPhase: number | null;
  jobStarted: boolean;
  deathPhase: number | null;
  deathY: number;
}

function track<T>(model: T, pos: Vec): Tracked<T> {
  return {
    model,
    phase: 0,
    last: { ...pos },
    moveWeight: 0,
    lastAttackTimer: 0,
    attackPhase: null,
    lastImpactSerial: 0,
    jobKind: null,
    jobPhase: null,
    jobStarted: false,
    deathPhase: null,
    deathY: 0,
  };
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
  private players = new Map<string, Tracked<Avatar>>();

  private builtForId: string | null = null;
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
  /** Readable animation clock: simulation-scaled, but capped during fast-forward. */
  private motionTime = 0;
  private lastSimElapsed = 0;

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

  /** Last rendered frame's draw-call count, used by the real-GL shot harness. */
  get drawCalls(): number {
    return this.renderer.info.render.calls;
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

  draw(state: GameState, localPlayerId: string): void {
    if (this.builtForId !== state.id) this.buildWorld(state);
    const localPlayer =
      state.players.find((player) => player.id === localPlayerId) ?? state.players[0];
    if (!localPlayer) return;

    const now = performance.now();
    const dt = Math.min((now - this.lastFrame) / 1000, 0.1);
    this.lastFrame = now;
    const elapsed = (now - this.startedAt) / 1000;
    const simDt = Math.max(0, state.elapsed - this.lastSimElapsed);
    const motionDt = Math.min(simDt, dt * CONFIG.animation.maxVisualTimeScale);
    this.lastSimElapsed = state.elapsed;
    this.motionTime += motionDt;

    this.updateLighting(state, localPlayer);
    this.syncPlayers(state, elapsed, dt, motionDt);
    this.syncSurvivors(state, elapsed, dt, motionDt);
    this.syncThreats(state, elapsed, dt, motionDt);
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
    this.village?.update(localPlayer.pos.x / U, localPlayer.pos.y / U, dt);
    this.updateInteriorLight(dt);
    this.updateCamera(localPlayer, dt);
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

    this.motionTime = state.elapsed;
    this.lastSimElapsed = state.elapsed;
    this.builtForId = state.id;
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
    for (const t of this.threats.values()) {
      this.scene.remove(t.model.root);
      disposeThreatModel(t.model);
    }
    this.threats.clear();
    this.containerMeshes.clear();
    for (const tracked of this.players.values()) {
      this.scene.remove(tracked.model.root);
      disposeAvatar(tracked.model);
    }
    this.players.clear();
  }

  // ---------------------------------------------------------------- dynamic

  private groundAt(pos: Vec): number {
    return this.terrain?.heightAt(pos.x / U, pos.y / U) ?? 0;
  }

  private syncPlayers(
    state: GameState,
    elapsed: number,
    dt: number,
    motionDt: number,
  ): void {
    const present = new Set<string>();
    for (const player of state.players) {
      present.add(player.id);
      let tracked = this.players.get(player.id);
      if (!tracked) {
        const avatar = buildAvatar(player.appearance);
        this.scene.add(avatar.root);
        tracked = track(avatar, player.pos);
        this.players.set(player.id, tracked);
      }
      const step = this.advance(tracked, player.pos, dt, tracked.model.strideScale);
      tracked.model.root.position.set(
        player.pos.x / U,
        this.groundAt(player.pos),
        player.pos.y / U,
      );
      if (step.moving || player.attackPending) {
        tracked.model.root.rotation.y = Math.atan2(player.facing.x, player.facing.y);
      }
      const attackProgress = this.advanceAttack(
        tracked,
        player.attackTimer,
        CONFIG.player.attackWindup,
        motionDt,
      );
      const staggerFloor = CONFIG.player.hurtInvuln - CONFIG.animation.hitStaggerSeconds;
      const hurtAmount =
        player.invulnTimer > staggerFloor
          ? (player.invulnTimer - staggerFloor) / CONFIG.animation.hitStaggerSeconds
          : 0;
      const searchProgress =
        player.searchTargetId !== null
          ? clamp(player.searchProgress / CONFIG.loot.searchSeconds, 0, 1)
          : null;
      const timeOffset = (seedFromString(player.id) / 0x100000000) * 10;
      animateAvatar(tracked.model, {
        walkPhase: tracked.phase,
        moveWeight: tracked.moveWeight,
        motionTime: this.motionTime + timeOffset,
        idleTime: elapsed + timeOffset,
        attackProgress,
        searchProgress,
        workProgress: null,
        hurtAmount,
      });
    }
    for (const [id, tracked] of this.players) {
      if (present.has(id)) continue;
      this.scene.remove(tracked.model.root);
      disposeAvatar(tracked.model);
      this.players.delete(id);
    }
  }

  private syncSurvivors(
    state: GameState,
    elapsed: number,
    dt: number,
    motionDt: number,
  ): void {
    const alive = new Set<number>();
    for (const s of state.survivors) {
      alive.add(s.id);
      let tracked = this.avatars.get(s.id);
      if (!tracked) {
        const avatar = buildAvatar(s.appearance);
        this.scene.add(avatar.root);
        tracked = track(avatar, s.pos);
        this.avatars.set(s.id, tracked);
      }
      const step = this.advance(tracked, s.pos, dt, tracked.model.strideScale);
      tracked.model.root.position.set(s.pos.x / U, this.groundAt(s.pos), s.pos.y / U);
      if (step.moving) tracked.model.root.rotation.y = Math.atan2(step.dx, step.dy);

      const guardTarget =
        s.targetThreatId === null
          ? null
          : state.threats.find((threat) => threat.id === s.targetThreatId) ?? null;
      if (s.activity === 'guarding' && guardTarget) {
        tracked.model.root.rotation.y = Math.atan2(
          guardTarget.pos.x - s.pos.x,
          guardTarget.pos.y - s.pos.y,
        );
      } else if (s.activity === 'building') {
        // Builders work outward toward the perimeter instead of hammering the
        // centre of the yard.
        tracked.model.root.rotation.y = Math.atan2(
          s.pos.x - state.base.pos.x,
          s.pos.y - state.base.pos.y,
        );
      }

      const guardProgress = this.advanceAttack(
        tracked,
        s.attackTimer,
        CONFIG.jobs.guardAttackWindup,
        motionDt,
      );
      const requestedJob =
        s.activity === 'building'
          ? 'build'
          : s.activity === 'foraging'
            ? 'forage'
            : null;
      const job = this.advanceJobAction(
        tracked,
        requestedJob,
        motionDt,
        (s.id * 0.173) % 1,
      );
      animateAvatar(tracked.model, {
        walkPhase: tracked.phase,
        moveWeight: tracked.moveWeight,
        motionTime: this.motionTime + s.id * 0.29,
        idleTime: elapsed + s.id * 0.41,
        attackProgress: s.activity === 'guarding' ? guardProgress : null,
        searchProgress: job?.kind === 'forage' ? job.progress : null,
        workProgress: job?.kind === 'build' ? job.progress : null,
        hurtAmount: 0,
      });
    }
    for (const [id, tracked] of [...this.avatars]) {
      if (alive.has(id)) continue;
      this.scene.remove(tracked.model.root);
      disposeAvatar(tracked.model);
      this.avatars.delete(id);
    }
  }

  private syncThreats(
    state: GameState,
    elapsed: number,
    dt: number,
    motionDt: number,
  ): void {
    const alive = new Set<number>();
    for (const th of state.threats) {
      alive.add(th.id);
      let tracked = this.threats.get(th.id);
      if (!tracked) {
        const model = buildThreatModel(th.kind.id, th.kind.color);
        this.scene.add(model.root);
        tracked = track(model, th.pos);
        this.threats.set(th.id, tracked);
      }
      tracked.deathPhase = null;
      const step = this.advance(tracked, th.pos, dt, tracked.model.strideScale);
      tracked.model.root.position.set(th.pos.x / U, this.groundAt(th.pos), th.pos.y / U);
      tracked.model.root.rotation.z = 0;
      const attackTarget = this.threatAttackTarget(state, th);
      if (attackTarget) {
        this.turnThreatToward(
          tracked.model.root,
          Math.atan2(attackTarget.x - th.pos.x, attackTarget.y - th.pos.y),
          dt,
        );
      } else if (step.moving) {
        this.turnThreatToward(
          tracked.model.root,
          Math.atan2(step.dx, step.dy),
          dt,
        );
      }
      // One phase across the whole swing. The telegraph is read straight off the
      // simulation's pending flag, and the follow-through is integrated from the
      // impact event, so the clip's contact key lands on the frame the damage
      // actually does.
      const recovery = this.advanceImpact(
        tracked,
        th.attackImpactSerial,
        // Capped at the cooldown, because the next telegraph starts exactly one
        // cooldown after impact and recovery wins the branch below. Uncapped,
        // the siege robot's 0.7s wind-up asked for 1.4s of follow-through and
        // ate the first 40% of its own next telegraph, then popped from the end
        // of one swing back into the middle of the next.
        Math.min(CONFIG.threats.attackCooldown, Math.max(0.5, th.kind.attackWindup * 2)),
        motionDt,
      );
      const telegraph = th.attackPending
        ? clamp(
            1 -
              (th.attackTimer - CONFIG.threats.attackCooldown) /
                Math.max(0.001, th.kind.attackWindup),
            0,
            1,
          )
        : null;
      const attackProgress =
        recovery !== null
          ? IMPACT_T + (1 - IMPACT_T) * recovery
          : telegraph !== null
            ? telegraph * IMPACT_T
            : null;
      tracked.model.update({
        walkPhase: tracked.phase,
        moveWeight: tracked.moveWeight,
        motionTime: this.motionTime + th.id * 0.29,
        idleTime: elapsed + th.id * 0.29,
        attackProgress,
        searchProgress: null,
        workProgress: null,
        hurtAmount: clamp(
          th.hurtTimer / CONFIG.animation.hitStaggerSeconds,
          0,
          1,
        ),
      });
      tracked.model.setHurt(th.hurtTimer > 0);
    }
    for (const [id, tracked] of [...this.threats]) {
      if (alive.has(id)) continue;
      if (tracked.deathPhase === null) {
        tracked.deathPhase = 0;
        tracked.deathY = tracked.model.root.position.y;
        tracked.model.setHurt(false);
      }
      tracked.deathPhase = Math.min(
        1,
        tracked.deathPhase + dt / CONFIG.animation.threatDeathSeconds,
      );
      const fall = 1 - Math.pow(1 - tracked.deathPhase, 3);
      tracked.model.root.rotation.z = (id % 2 === 0 ? -1 : 1) * fall * Math.PI * 0.48;
      const sink = Math.max(0, (tracked.deathPhase - 0.55) / 0.45);
      tracked.model.root.position.y = tracked.deathY - sink * sink * 0.28;
      if (tracked.deathPhase < 1) continue;
      this.scene.remove(tracked.model.root);
      disposeThreatModel(tracked.model);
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

  /** Advances the distance-driven walk cycle and eases the pose in/out. */
  private advance(
    tracked: Tracked<unknown>,
    pos: Vec,
    dt: number,
    strideScale: number,
  ): { moving: boolean; dx: number; dy: number } {
    const dx = pos.x - tracked.last.x;
    const dy = pos.y - tracked.last.y;
    const d = Math.hypot(dx, dy);
    tracked.last = { x: pos.x, y: pos.y };
    const moving = d > 0.4;
    const blend = Math.min(1, dt * CONFIG.animation.moveBlendPerSec);
    tracked.moveWeight += ((moving ? 1 : 0) - tracked.moveWeight) * blend;
    if (d > 0.05) {
      tracked.phase +=
        (d * CONFIG.animation.walkPhasePerPixel) / Math.max(0.35, strideScale);
    }
    return { moving, dx, dy };
  }

  /**
   * Turns through the shortest arc. Threats keep this renderer-only because
   * facing is presentation state; navigation and combat remain a flat 2D sim.
   */
  private turnThreatToward(root: THREE.Object3D, targetYaw: number, dt: number): void {
    const delta = Math.atan2(
      Math.sin(targetYaw - root.rotation.y),
      Math.cos(targetYaw - root.rotation.y),
    );
    const maxTurn = CONFIG.animation.threatTurnRadiansPerSec * dt;
    root.rotation.y += clamp(delta, -maxTurn, maxTurn);
  }

  /** The locked wind-up target, so a stopped attacker never strikes sideways. */
  private threatAttackTarget(state: GameState, threat: Threat): Vec | null {
    if (!threat.attackPending) return null;
    if (threat.attackTargetKind === 'wall') return state.base.pos;
    if (threat.attackTargetKind === 'player' && typeof threat.attackTargetId === 'string') {
      return state.players.find((player) => player.id === threat.attackTargetId)?.pos ?? null;
    }
    if (threat.attackTargetKind === 'survivor' && threat.attackTargetId !== null) {
      return state.survivors.find((s) => s.id === threat.attackTargetId)?.pos ?? null;
    }
    return null;
  }

  /**
   * Phase across a whole swing, 0..1, with contact at `IMPACT_T`.
   *
   * Detects the cooldown reset that means "an attack happened", then plays the
   * complete visual one-shot on the capped animation clock, so at ×16 this still
   * gets several readable frames instead of skipping the FX window.
   *
   * The clip is stretched so that its impact key falls exactly when the
   * simulation lands the hit: the swing runs for `windup / IMPACT_T` seconds, of
   * which the first `windup` is the telegraph. Phase is integrated rather than
   * derived from the timer so that a fast-forwarded swing still plays out at a
   * readable rate.
   */
  private advanceAttack(
    tracked: Tracked<unknown>,
    timer: number,
    windup: number,
    motionDt: number,
  ): number | null {
    if (timer > tracked.lastAttackTimer + 0.001) tracked.attackPhase = 0;
    tracked.lastAttackTimer = timer;
    if (tracked.attackPhase === null) return null;
    const progress = tracked.attackPhase;
    tracked.attackPhase += motionDt / Math.max(0.05, windup / IMPACT_T);
    if (tracked.attackPhase >= 1) tracked.attackPhase = null;
    return progress;
  }

  private advanceImpact(
    tracked: Tracked<unknown>,
    serial: number,
    duration: number,
    motionDt: number,
  ): number | null {
    if (serial !== tracked.lastImpactSerial) {
      tracked.lastImpactSerial = serial;
      tracked.attackPhase = 0;
    }
    if (tracked.attackPhase === null) return null;
    const progress = tracked.attackPhase;
    tracked.attackPhase += motionDt / duration;
    if (tracked.attackPhase >= 1) tracked.attackPhase = null;
    return progress;
  }

  private advanceJobAction(
    tracked: Tracked<unknown>,
    requested: 'build' | 'forage' | null,
    motionDt: number,
    phaseOffset: number,
  ): { kind: 'build' | 'forage'; progress: number } | null {
    if (requested !== null && tracked.jobKind !== requested) {
      tracked.jobKind = requested;
      tracked.jobPhase = tracked.jobStarted ? 0 : phaseOffset;
      tracked.jobStarted = true;
    } else if (requested !== null && tracked.jobPhase === null) {
      tracked.jobKind = requested;
      tracked.jobPhase = 0;
    }
    if (tracked.jobKind === null || tracked.jobPhase === null) return null;

    const kind = tracked.jobKind;
    const progress = tracked.jobPhase;
    const cooldown =
      kind === 'build'
        ? CONFIG.jobs.builderWorkCooldown
        : CONFIG.jobs.forageWorkCooldown;
    tracked.jobPhase += motionDt / cooldown;
    if (tracked.jobPhase >= 1) {
      tracked.jobPhase = null;
      tracked.jobKind = null;
    }
    return { kind, progress };
  }

  private updateCamera(player: Player, dt: number): void {
    const px = player.pos.x / U;
    const pz = player.pos.y / U;
    const ground = this.groundAt(player.pos);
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

  private updateLighting(state: GameState, player: Player): void {
    const t = state.phase === 'prep' ? 0.35 : state.dayProgress;
    // The world sours as the nights stack up.
    const ash = clamp((state.nightsSurvived - 2) / 7, 0, 0.7);
    const sample = sampleSky(t, ash, this.skySample);
    const darkness = sample.darkness;

    const px = player.pos.x / U;
    const pz = player.pos.y / U;
    const ground = this.groundAt(player.pos);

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
