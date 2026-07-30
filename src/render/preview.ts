import * as THREE from 'three';
import type { Appearance } from './appearance';
import { animateAvatar, buildAvatar, disposeAvatar, type Avatar } from './avatar';

/**
 * The turntable in the character creator. Same `buildAvatar` as the game, so
 * the preview cannot drift from what you actually play.
 */
export class AvatarPreview {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(38, 1, 0.1, 40);
  private avatar: Avatar | null = null;
  private yaw = 0.4;
  private spin = true;
  private walking = false;
  private phase = 0;
  private moveWeight = 0;
  private elapsed = 0;
  private running = false;
  private lastTime = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;

    this.camera.position.set(0, 1.35, 3.3);
    this.camera.lookAt(0, 0.92, 0);

    this.scene.add(new THREE.HemisphereLight('#dfeaff', '#3a3f46', 1.1));
    const key = new THREE.DirectionalLight('#fff4e0', 1.5);
    key.position.set(2.5, 5, 3.5);
    key.castShadow = true;
    key.shadow.mapSize.set(512, 512);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight('#8fc0ff', 0.6);
    rim.position.set(-3, 2, -3);
    this.scene.add(rim);

    const disc = new THREE.Mesh(
      new THREE.CylinderGeometry(1.25, 1.35, 0.12, 40),
      new THREE.MeshLambertMaterial({ color: '#2a3138' }),
    );
    disc.position.y = -0.06;
    disc.receiveShadow = true;
    this.scene.add(disc);

    this.bindDrag();
  }

  private bindDrag(): void {
    let dragging = false;
    let lastX = 0;
    this.canvas.addEventListener('pointerdown', (e) => {
      dragging = true;
      this.spin = false;
      lastX = e.clientX;
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      this.yaw += (e.clientX - lastX) * 0.012;
      lastX = e.clientX;
    });
    const stop = (): void => {
      dragging = false;
    };
    this.canvas.addEventListener('pointerup', stop);
    this.canvas.addEventListener('pointercancel', stop);
  }

  setAppearance(appearance: Appearance): void {
    if (this.avatar) {
      this.scene.remove(this.avatar.root);
      disposeAvatar(this.avatar);
    }
    this.avatar = buildAvatar(appearance);
    this.avatar.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.castShadow = true;
    });
    this.scene.add(this.avatar.root);
  }

  toggleWalk(): boolean {
    this.walking = !this.walking;
    return this.walking;
  }

  toggleSpin(): boolean {
    this.spin = !this.spin;
    return this.spin;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    const frame = (now: number): void => {
      if (!this.running) return;
      const dt = Math.min((now - this.lastTime) / 1000, 0.05);
      this.lastTime = now;
      this.tick(dt);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  stop(): void {
    this.running = false;
  }

  /** Release the WebGL context; browsers only allow a handful at a time. */
  dispose(): void {
    this.stop();
    if (this.avatar) {
      this.scene.remove(this.avatar.root);
      disposeAvatar(this.avatar);
      this.avatar = null;
    }
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }

  private tick(dt: number): void {
    this.elapsed += dt;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w > 0 && h > 0) {
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
    if (this.spin) this.yaw += dt * 0.5;
    if (this.avatar) {
      this.avatar.root.rotation.y = this.yaw;
      this.moveWeight += ((this.walking ? 1 : 0) - this.moveWeight) * Math.min(1, dt * 10);
      if (this.walking) this.phase += dt * 5;
      animateAvatar(this.avatar, {
        walkPhase: this.phase,
        moveWeight: this.moveWeight,
        motionTime: this.elapsed,
        idleTime: this.elapsed,
        attackProgress: null,
        searchProgress: null,
        workProgress: null,
        hurtAmount: 0,
      });
    }
    this.renderer.render(this.scene, this.camera);
  }
}
