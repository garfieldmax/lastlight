import { clamp } from '../core/math';
import { CONFIG, NIGHT_START } from '../game/config';
import type { GameState } from '../game/types';
import { Tile } from '../game/types';

const TILE_COLORS: Record<number, string> = {
  [Tile.Grass]: '#2c4433',
  [Tile.Road]: '#3a3a3c',
  [Tile.Tree]: '#22351f',
  [Tile.Water]: '#1f3b52',
  [Tile.Floor]: '#4a4038',
  [Tile.Wall]: '#6a5c4d',
};

const RESOURCE_COLORS = {
  food: '#8fd06f',
  scrap: '#c8a24a',
  meds: '#e06f8a',
} as const;

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  width = 0;
  height = 0;

  constructor(private canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2d canvas context unavailable');
    this.ctx = ctx;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = this.canvas.clientWidth;
    this.height = this.canvas.clientHeight;
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
  }

  draw(state: GameState): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    const cam = this.camera(state);
    ctx.save();
    ctx.translate(-cam.x, -cam.y);

    this.drawTiles(cam);
    this.drawTilesFor(state, cam);
    this.drawBase(state);
    this.drawContainers(state);
    this.drawSurvivors(state);
    this.drawThreats(state);
    this.drawPlayer(state);

    ctx.restore();
    this.drawDarkness(state, cam);
  }

  private camera(state: GameState): { x: number; y: number } {
    const worldW = CONFIG.mapW * CONFIG.tile;
    const worldH = CONFIG.mapH * CONFIG.tile;
    const x = clamp(state.player.pos.x - this.width / 2, 0, Math.max(0, worldW - this.width));
    const y = clamp(state.player.pos.y - this.height / 2, 0, Math.max(0, worldH - this.height));
    return { x, y };
  }

  private drawTiles(cam: { x: number; y: number }): void {
    // Background fill behind any out-of-bounds area.
    this.ctx.fillStyle = '#12181c';
    this.ctx.fillRect(cam.x, cam.y, this.width, this.height);
  }

  private drawTilesFor(state: GameState, cam: { x: number; y: number }): void {
    const ctx = this.ctx;
    const t = CONFIG.tile;
    const x0 = Math.max(0, Math.floor(cam.x / t));
    const y0 = Math.max(0, Math.floor(cam.y / t));
    const x1 = Math.min(CONFIG.mapW - 1, Math.ceil((cam.x + this.width) / t));
    const y1 = Math.min(CONFIG.mapH - 1, Math.ceil((cam.y + this.height) / t));

    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const v = state.tiles[ty * CONFIG.mapW + tx]!;
        ctx.fillStyle = TILE_COLORS[v] ?? '#000';
        ctx.fillRect(tx * t, ty * t, t, t);

        if (v === Tile.Grass && ((tx * 7 + ty * 13) % 11 === 0)) {
          ctx.fillStyle = 'rgba(255,255,255,0.03)';
          ctx.fillRect(tx * t, ty * t, t, t);
        }
        if (v === Tile.Tree) {
          ctx.fillStyle = '#3c6b3a';
          ctx.beginPath();
          ctx.arc(tx * t + t / 2, ty * t + t / 2, t * 0.36, 0, Math.PI * 2);
          ctx.fill();
        }
        if (v === Tile.Wall) {
          ctx.strokeStyle = 'rgba(0,0,0,0.35)';
          ctx.lineWidth = 1;
          ctx.strokeRect(tx * t + 0.5, ty * t + 0.5, t - 1, t - 1);
        }
      }
    }
  }

  private drawBase(state: GameState): void {
    const ctx = this.ctx;
    const r = CONFIG.base.radiusTiles * CONFIG.tile;
    const { x, y } = state.base.pos;

    ctx.save();
    ctx.setLineDash([8, 6]);
    ctx.lineWidth = 2;
    const breached = state.base.wallHp <= 0;
    ctx.strokeStyle = breached ? 'rgba(224,111,138,0.85)' : 'rgba(143,208,111,0.55)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Wall integrity arc.
    if (!breached) {
      const pct = state.base.wallHp / state.base.wallMaxHp;
      ctx.save();
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(143,208,111,0.75)';
      ctx.beginPath();
      ctx.arc(x, y, r - 6, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct);
      ctx.stroke();
      ctx.restore();
    }

    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.font = '12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('BASE', x, y - r - 8);
  }

  private drawContainers(state: GameState): void {
    const ctx = this.ctx;
    for (const c of state.containers) {
      if (c.searched) {
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        ctx.fillRect(c.pos.x - 6, c.pos.y - 6, 12, 12);
        continue;
      }
      ctx.fillStyle = RESOURCE_COLORS[c.kind];
      ctx.fillRect(c.pos.x - 8, c.pos.y - 8, 16, 16);
      ctx.strokeStyle = 'rgba(0,0,0,0.5)';
      ctx.lineWidth = 2;
      ctx.strokeRect(c.pos.x - 8, c.pos.y - 8, 16, 16);
    }
  }

  private drawSurvivors(state: GameState): void {
    const ctx = this.ctx;
    for (const s of state.survivors) {
      ctx.fillStyle = s.status === 'home' ? '#7fc8e8' : '#d9e0e8';
      ctx.beginPath();
      ctx.arc(s.pos.x, s.pos.y, 9, 0, Math.PI * 2);
      ctx.fill();

      if (s.status === 'waiting') {
        ctx.fillStyle = '#f0d46f';
        ctx.font = 'bold 14px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('!', s.pos.x, s.pos.y - 13);
      }
      if (s.status === 'home') {
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.font = '9px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(s.job[0]!.toUpperCase(), s.pos.x, s.pos.y + 3);
      }
    }
  }

  private drawThreats(state: GameState): void {
    const ctx = this.ctx;
    for (const t of state.threats) {
      ctx.fillStyle = t.hurtTimer > 0 ? '#ffffff' : t.kind.color;
      ctx.beginPath();
      ctx.arc(t.pos.x, t.pos.y, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.lineWidth = 2;
      ctx.stroke();

      const pct = clamp(t.hp / t.kind.hp, 0, 1);
      if (pct < 1) {
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillRect(t.pos.x - 11, t.pos.y - 17, 22, 4);
        ctx.fillStyle = '#e06f8a';
        ctx.fillRect(t.pos.x - 11, t.pos.y - 17, 22 * pct, 4);
      }
    }
  }

  private drawPlayer(state: GameState): void {
    const ctx = this.ctx;
    const p = state.player;

    if (p.attackTimer > CONFIG.player.attackCooldown * 0.55) {
      const angle = Math.atan2(p.facing.y, p.facing.x);
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.beginPath();
      ctx.moveTo(p.pos.x, p.pos.y);
      ctx.arc(p.pos.x, p.pos.y, CONFIG.player.attackRange, angle - 0.9, angle + 0.9);
      ctx.closePath();
      ctx.fill();
    }

    ctx.fillStyle = p.invulnTimer > 0 ? '#ffffff' : p.species.color;
    ctx.beginPath();
    ctx.arc(p.pos.x, p.pos.y, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.strokeStyle = '#1a1a1a';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(p.pos.x, p.pos.y);
    ctx.lineTo(p.pos.x + p.facing.x * 15, p.pos.y + p.facing.y * 15);
    ctx.stroke();
  }

  /** Night is a radial gradient centred on the player, so you carry a lamp. */
  private drawDarkness(state: GameState, cam: { x: number; y: number }): void {
    const ctx = this.ctx;
    let darkness = 0;
    if (state.phase === 'prep') {
      darkness = 0.1;
    } else {
      const d = state.dayProgress;
      if (d >= NIGHT_START) {
        const into = (d - NIGHT_START) / (1 - NIGHT_START);
        darkness = 0.72 * Math.sin(Math.PI * clamp(into, 0, 1)) + 0.18;
      } else {
        darkness = 0.12;
      }
    }
    if (darkness <= 0.02) return;

    const px = state.player.pos.x - cam.x;
    const py = state.player.pos.y - cam.y;
    const lampRadius = darkness > 0.4 ? 230 : 520;
    const g = ctx.createRadialGradient(px, py, lampRadius * 0.25, px, py, lampRadius);
    g.addColorStop(0, `rgba(6,10,26,0)`);
    g.addColorStop(1, `rgba(6,10,26,${darkness.toFixed(3)})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, this.width, this.height);

    ctx.fillStyle = `rgba(6,10,26,${(darkness * 0.55).toFixed(3)})`;
    ctx.fillRect(0, 0, this.width, this.height);
  }
}
