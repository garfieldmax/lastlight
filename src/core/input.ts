export class Input {
  private down = new Set<string>();
  private pressedThisFrame = new Set<string>();

  /**
   * Camera yaw in radians, pushed in from the renderer each frame.
   *
   * Movement has to be screen-relative or a rotated camera makes W walk you
   * toward yourself. Rotating here — the one place raw keys become a direction
   * — keeps every system ignorant of the camera, so nothing under `game/` has
   * to know that a renderer exists.
   */
  viewYaw = 0;

  constructor(target: EventTarget = window) {
    target.addEventListener('keydown', (e) => {
      const ev = e as KeyboardEvent;
      if (isTypingTarget(ev.target)) return;
      if (ev.repeat) return;
      const key = ev.code;
      this.down.add(key);
      this.pressedThisFrame.add(key);
      if (BLOCKED.has(key)) ev.preventDefault();
    });
    target.addEventListener('keyup', (e) => {
      this.down.delete((e as KeyboardEvent).code);
    });
    window.addEventListener('blur', () => {
      this.down.clear();
    });
  }

  isDown(...codes: string[]): boolean {
    return codes.some((c) => this.down.has(c));
  }

  wasPressed(...codes: string[]): boolean {
    return codes.some((c) => this.pressedThisFrame.has(c));
  }

  /** Call at the end of every frame. */
  endFrame(): void {
    this.pressedThisFrame.clear();
  }

  axis(): { x: number; y: number } {
    let x = 0;
    let y = 0;
    if (this.isDown('KeyA', 'ArrowLeft')) x -= 1;
    if (this.isDown('KeyD', 'ArrowRight')) x += 1;
    if (this.isDown('KeyW', 'ArrowUp')) y -= 1;
    if (this.isDown('KeyS', 'ArrowDown')) y += 1;
    const len = Math.hypot(x, y);
    if (len === 0) return { x: 0, y: 0 };
    x /= len;
    y /= len;
    if (this.viewYaw === 0) return { x, y };

    // Screen "away from camera" and "screen right", in game axes. At yaw 0 this
    // is the identity, so the default camera behaves exactly as it always did.
    const fx = -Math.sin(this.viewYaw);
    const fy = -Math.cos(this.viewYaw);
    return { x: -fy * x + fx * -y, y: fx * x + fy * -y };
  }
}

const BLOCKED = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
  'Tab',
]);

function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  return !!element?.closest('input, textarea, select, [contenteditable="true"]');
}
