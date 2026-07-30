import * as THREE from 'three';
import { clamp, type Vec } from '../core/math';
import { CONFIG, NIGHT_START } from '../game/config';
import type { Container, GameState, ResourceId } from '../game/types';
import { Tile } from '../game/types';
import { animateAvatar, buildAvatar, disposeAvatar, type Avatar } from './avatar';
import { buildThreatModel, type ThreatModel } from './threatModel';

/** Game logic is in pixels; the scene is in tiles. */
const U = CONFIG.tile;

const GROUND_COLORS: Record<number, string> = {
  [Tile.Grass]: '#3c5c42',
  [Tile.Road]: '#54544f',
  [Tile.Tree]: '#31492f',
  [Tile.Water]: '#2d5876',
  [Tile.Floor]: '#6b5c4a',
  [Tile.Wall]: '#8a7a66',
};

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

export class SceneRenderer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;

  private sun: THREE.DirectionalLight;
  private ambient: THREE.HemisphereLight;
  private lamp: THREE.PointLight;
  private beacon: THREE.PointLight;
  private fog: THREE.Fog;

  private worldGroup = new THREE.Group();
  private fencePosts: THREE.Mesh[] = [];
  private fenceRail: THREE.Mesh | null = null;
  private containerMeshes = new Map<number, THREE.Mesh>();
  private avatars = new Map<number, Tracked<Avatar>>();
  private threats = new Map<number, Tracked<ThreatModel>>();
  private player: Tracked<Avatar> | null = null;

  private builtFor: GameState | null = null;
  private zoom = 1;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.camera = new THREE.PerspectiveCamera(50, 1, 0.5, 200);

    this.fog = new THREE.Fog('#0b1220', 20, 55);
    this.scene.fog = this.fog;
    this.scene.background = new THREE.Color('#0b1220');

    this.ambient = new THREE.HemisphereLight('#cfe3ff', '#2d3a2c', 0.9);
    this.scene.add(this.ambient);

    this.sun = new THREE.DirectionalLight('#fff2d6', 1.5);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    const cam = this.sun.shadow.camera;
    cam.left = -16;
    cam.right = 16;
    cam.top = 16;
    cam.bottom = -16;
    cam.near = 1;
    cam.far = 60;
    this.scene.add(this.sun, this.sun.target);

    this.lamp = new THREE.PointLight('#ffd9a0', 0, 9, 2);
    this.scene.add(this.lamp);

    this.beacon = new THREE.PointLight('#9fd4ff', 0, 16, 2);
    this.scene.add(this.beacon);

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

    this.syncPlayer(state);
    this.syncSurvivors(state);
    this.syncThreats(state);
    this.syncContainers(state);
    this.syncBase(state);
    this.updateLighting(state);
    this.updateCamera(state);

    this.renderer.render(this.scene, this.camera);
  }

  // ---------------------------------------------------------------- static world

  private buildWorld(state: GameState): void {
    this.clearWorld();

    // A big dull plane under everything so the world edge fades into haze
    // instead of showing sky through the floor.
    const backdrop = new THREE.Mesh(
      new THREE.PlaneGeometry(400, 400),
      new THREE.MeshLambertMaterial({ color: '#22322a' }),
    );
    backdrop.rotation.x = -Math.PI / 2;
    backdrop.position.set(CONFIG.mapW / 2, -0.08, CONFIG.mapH / 2);
    this.worldGroup.add(backdrop);

    this.worldGroup.add(this.buildGround(state));
    const walls = this.buildWalls(state);
    if (walls) this.worldGroup.add(walls);
    for (const tree of this.buildTrees(state)) this.worldGroup.add(tree);
    this.buildFence(state);

    this.builtFor = state;
  }

  private clearWorld(): void {
    for (const child of [...this.worldGroup.children]) {
      this.worldGroup.remove(child);
      child.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          const m = obj.material;
          if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
          else m.dispose();
        }
      });
    }
    for (const t of this.avatars.values()) disposeAvatar(t.model);
    this.avatars.clear();
    for (const t of this.threats.values()) this.scene.remove(t.model.root);
    this.threats.clear();
    this.containerMeshes.clear();
    this.fencePosts = [];
    this.fenceRail = null;
    if (this.player) {
      this.scene.remove(this.player.model.root);
      disposeAvatar(this.player.model);
      this.player = null;
    }
  }

  /** The tile map is painted once into a texture rather than meshed per tile. */
  private buildGround(state: GameState): THREE.Mesh {
    const px = 16;
    const canvas = document.createElement('canvas');
    canvas.width = CONFIG.mapW * px;
    canvas.height = CONFIG.mapH * px;
    const ctx = canvas.getContext('2d')!;
    for (let ty = 0; ty < CONFIG.mapH; ty++) {
      for (let tx = 0; tx < CONFIG.mapW; tx++) {
        const v = state.tiles[ty * CONFIG.mapW + tx]!;
        ctx.fillStyle = GROUND_COLORS[v] ?? '#000';
        ctx.fillRect(tx * px, ty * px, px, px);
        if (v === Tile.Grass && (tx * 7 + ty * 13) % 11 === 0) {
          ctx.fillStyle = 'rgba(255,255,255,0.05)';
          ctx.fillRect(tx * px, ty * px, px, px);
        }
      }
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.colorSpace = THREE.SRGBColorSpace;

    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(CONFIG.mapW, CONFIG.mapH),
      new THREE.MeshLambertMaterial({ map: texture }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(CONFIG.mapW / 2, 0, CONFIG.mapH / 2);
    mesh.receiveShadow = true;
    return mesh;
  }

  private buildWalls(state: GameState): THREE.InstancedMesh | null {
    const cells: number[] = [];
    for (let i = 0; i < state.tiles.length; i++) {
      if (state.tiles[i] === Tile.Wall) cells.push(i);
    }
    if (cells.length === 0) return null;

    const mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1.6, 1),
      new THREE.MeshLambertMaterial({ color: '#a08e77' }),
      cells.length,
    );
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const m = new THREE.Matrix4();
    cells.forEach((index, i) => {
      const tx = index % CONFIG.mapW;
      const ty = Math.floor(index / CONFIG.mapW);
      m.makeTranslation(tx + 0.5, 0.8, ty + 0.5);
      mesh.setMatrixAt(i, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    return mesh;
  }

  private buildTrees(state: GameState): THREE.InstancedMesh[] {
    const cells: number[] = [];
    for (let i = 0; i < state.tiles.length; i++) {
      if (state.tiles[i] === Tile.Tree) cells.push(i);
    }
    if (cells.length === 0) return [];

    const trunks = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.11, 0.15, 1, 6),
      new THREE.MeshLambertMaterial({ color: '#5b4229' }),
      cells.length,
    );
    const crowns = new THREE.InstancedMesh(
      new THREE.ConeGeometry(0.55, 1.5, 7),
      new THREE.MeshLambertMaterial({ color: '#3f7a41' }),
      cells.length,
    );
    trunks.castShadow = true;
    crowns.castShadow = true;

    const m = new THREE.Matrix4();
    cells.forEach((index, i) => {
      const tx = (index % CONFIG.mapW) + 0.5;
      const ty = Math.floor(index / CONFIG.mapW) + 0.5;
      // Deterministic per-tile jitter so the woods do not look stamped.
      const jitter = ((index * 2654435761) % 1000) / 1000;
      const scale = 0.85 + jitter * 0.4;
      m.makeTranslation(tx, 0.5 * scale, ty);
      m.scale(new THREE.Vector3(1, scale, 1));
      trunks.setMatrixAt(i, m);
      m.makeTranslation(tx, (1 + 0.75) * scale, ty);
      m.scale(new THREE.Vector3(scale, scale, scale));
      crowns.setMatrixAt(i, m);
    });
    trunks.instanceMatrix.needsUpdate = true;
    crowns.instanceMatrix.needsUpdate = true;
    return [trunks, crowns];
  }

  /** The abstract perimeter, drawn as a ring of posts you can see fall. */
  private buildFence(state: GameState): void {
    const radius = CONFIG.base.radiusTiles;
    const count = 34;
    const bx = state.base.pos.x / U;
    const bz = state.base.pos.y / U;

    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2;
      const post = new THREE.Mesh(
        new THREE.BoxGeometry(0.26, 1, 0.26),
        new THREE.MeshLambertMaterial({ color: '#8fd06f' }),
      );
      post.position.set(bx + Math.cos(angle) * radius, 0.5, bz + Math.sin(angle) * radius);
      post.rotation.y = -angle;
      post.castShadow = true;
      this.fencePosts.push(post);
      this.worldGroup.add(post);
    }

    // A rail tying the posts together so the perimeter reads as one wall.
    this.fenceRail = new THREE.Mesh(
      new THREE.TorusGeometry(radius, 0.06, 5, 48),
      new THREE.MeshLambertMaterial({ color: '#8fd06f' }),
    );
    this.fenceRail.rotation.x = Math.PI / 2;
    this.fenceRail.position.set(bx, 0.75, bz);
    this.worldGroup.add(this.fenceRail);
  }

  // ---------------------------------------------------------------- dynamic

  private syncPlayer(state: GameState): void {
    if (!this.player) {
      const avatar = buildAvatar(state.setup.appearance);
      this.scene.add(avatar.root);
      this.player = { model: avatar, phase: 0, last: { ...state.player.pos } };
    }
    const t = this.player;
    const step = this.advance(t, state.player.pos);
    t.model.root.position.set(state.player.pos.x / U, 0, state.player.pos.y / U);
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
      tracked.model.root.position.set(s.pos.x / U, 0, s.pos.y / U);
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
      const y = tracked.model.root.position.y;
      tracked.model.root.position.set(th.pos.x / U, y, th.pos.y / U);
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
        mesh = new THREE.Mesh(
          new THREE.BoxGeometry(0.5, 0.42, 0.5),
          new THREE.MeshLambertMaterial({ color: RESOURCE_COLORS[c.kind] }),
        );
        mesh.position.set(c.pos.x / U, 0.21, c.pos.y / U);
        mesh.castShadow = true;
        this.containerMeshes.set(c.id, mesh);
        this.worldGroup.add(mesh);
      }
      this.applySearched(mesh, c);
    }
  }

  private applySearched(mesh: THREE.Mesh, c: Container): void {
    const material = mesh.material as THREE.MeshLambertMaterial;
    const wanted = c.searched ? '#4b4b46' : RESOURCE_COLORS[c.kind];
    if (material.color.getHexString() !== wanted.slice(1)) material.color.set(wanted);
    mesh.scale.y = c.searched ? 0.45 : 1;
    mesh.position.y = c.searched ? 0.095 : 0.21;
  }

  private syncBase(state: GameState): void {
    const pct = state.base.wallHp / state.base.wallMaxHp;
    const breached = state.base.wallHp <= 0;
    const height = 0.85 + state.base.wallLevel * 0.25;
    const color = breached ? '#7a3b48' : pct > 0.5 ? '#8fd06f' : '#e8c15a';

    if (this.fenceRail) {
      this.fenceRail.visible = !breached;
      this.fenceRail.position.y = height * 0.8;
      (this.fenceRail.material as THREE.MeshLambertMaterial).color.set(color);
    }

    this.fencePosts.forEach((post, i) => {
      post.scale.y = height;
      post.position.y = (height * 1) / 2;
      (post.material as THREE.MeshLambertMaterial).color.set(color);
      if (breached) {
        // Knock every third post flat so a breach reads at a glance.
        const fallen = i % 3 === 0;
        post.rotation.z = fallen ? Math.PI / 2 : 0;
        post.position.y = fallen ? 0.1 : (height * 1) / 2;
      } else {
        post.rotation.z = 0;
      }
    });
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

  private updateCamera(state: GameState): void {
    const px = state.player.pos.x / U;
    const pz = state.player.pos.y / U;
    const z = this.zoom;
    this.camera.position.set(px, 13 * z, pz + 10 * z);
    this.camera.lookAt(px, 0.9, pz - 1.2);
  }

  private updateLighting(state: GameState): void {
    const darkness = this.darknessFor(state);
    const px = state.player.pos.x / U;
    const pz = state.player.pos.y / U;

    // Sun arcs across the sky and reddens at dusk.
    const t = state.phase === 'prep' ? 0.35 : state.dayProgress;
    const sunAngle = Math.PI * clamp(t / NIGHT_START, 0, 1);
    this.sun.position.set(px + Math.cos(sunAngle) * 18, 6 + Math.sin(sunAngle) * 18, pz - 8);
    this.sun.target.position.set(px, 0, pz);
    // A little moonlight always remains, or the night is unplayable.
    this.sun.intensity = 1.7 * (1 - darkness) + darkness * 0.4;
    this.sun.color.set(darkness > 0.6 ? '#93b4e8' : darkness > 0.3 ? '#ffb27a' : '#fff2d6');

    this.ambient.intensity = 0.95 - darkness * 0.62;
    this.ambient.groundColor.set(darkness > 0.5 ? '#161c26' : '#2d3a2c');

    const sky = new THREE.Color('#8fc0e8').lerp(new THREE.Color('#070b16'), darkness);
    this.scene.background = sky;
    this.fog.color.copy(sky);
    this.fog.near = 16 - darkness * 10;
    this.fog.far = 46 - darkness * 27;

    this.lamp.position.set(px, 1.8, pz);
    this.lamp.intensity = darkness * 26;

    this.beacon.position.set(state.base.pos.x / U, 2.4, state.base.pos.y / U);
    this.beacon.intensity = darkness * 16;
  }

  private darknessFor(state: GameState): number {
    if (state.phase === 'prep') return 0.06;
    const d = state.dayProgress;
    if (d < NIGHT_START) return 0.06 + clamp((d / NIGHT_START) * 0.18, 0, 0.18);
    const into = (d - NIGHT_START) / (1 - NIGHT_START);
    return clamp(0.3 + Math.sin(Math.PI * into) * 0.52, 0, 0.82);
  }
}
