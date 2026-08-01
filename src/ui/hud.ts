import { formatClock } from '../core/math';
import { CONFIG } from '../game/config';
import { carriedTotal, carryCapacity, homeSurvivors } from '../game/state';
import { foodRunwayMinutes } from '../game/systems/base';
import type { GameState, JobId } from '../game/types';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing element #${id}`);
  return node as T;
}

export interface TimeState {
  timeScale: number;
  paused: boolean;
  canControlTime: boolean;
}

export interface HudHandlers {
  onSpeed(scale: number): void;
  onTogglePause(): void;
  /** Skip the prep phase with a stocked, staffed base. */
  onDebugAdvance(): void;
}

export class Hud {
  private root = el('hud');
  private phaseLabel = el('phase-label');
  private clockValue = el('clock-value');
  private clock = document.querySelector<HTMLElement>('.clock')!;
  private food = el('stat-food');
  private runway = el('stat-runway');
  private foodStat = document.querySelector<HTMLElement>('.stat.food')!;
  private scrap = el('stat-scrap');
  private meds = el('stat-meds');
  private people = el('stat-people');
  private party = el('stat-party');
  private threats = el('stat-threats');
  private wall = el('stat-wall');
  private hpFill = el('hp-fill');
  private hpLabel = el('hp-label');
  private carryFill = el('carry-fill');
  private carryLabel = el('carry-label');
  private jobs = el('jobs');
  private log = el('log');
  private prompt = el('prompt');
  private speedButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-speed]')];
  private pauseButton = el<HTMLButtonElement>('pause-btn');
  private debugButton = el<HTMLButtonElement>('debug-advance-btn');

  private lastLogAt = -1;
  private lastPhase = '';

  constructor(handlers: HudHandlers) {
    // Blur after every click, or the button keeps focus and swallows Space.
    for (const btn of this.speedButtons) {
      btn.addEventListener('click', () => {
        handlers.onSpeed(Number(btn.dataset.speed));
        btn.blur();
      });
    }
    this.pauseButton.addEventListener('click', () => {
      handlers.onTogglePause();
      this.pauseButton.blur();
    });
    this.debugButton.addEventListener('click', () => {
      handlers.onDebugAdvance();
      this.debugButton.blur();
    });
  }

  show(): void {
    this.root.hidden = false;
  }

  hide(): void {
    this.root.hidden = true;
  }

  update(state: GameState, localPlayerId: string, time: TimeState): void {
    const player = state.players.find((candidate) => candidate.id === localPlayerId);
    if (!player) return;
    for (const btn of this.speedButtons) {
      btn.classList.toggle('active', !time.paused && Number(btn.dataset.speed) === time.timeScale);
      btn.disabled = !time.canControlTime;
    }
    this.pauseButton.disabled = !time.canControlTime;
    this.debugButton.disabled = !time.canControlTime;
    this.pauseButton.classList.toggle('paused', time.paused);
    this.pauseButton.textContent = time.paused ? '▶' : '❚❚';

    if (state.phase !== this.lastPhase) {
      this.lastPhase = state.phase;
      this.debugButton.title =
        state.phase === 'prep'
          ? `Debug: stock the base, bring in ${CONFIG.debug.survivors}, skip to nightfall`
          : `Debug: stock the base, bring in ${CONFIG.debug.survivors} more`;
    }

    if (state.phase === 'prep') {
      this.phaseLabel.textContent = 'UNTIL IT BEGINS';
      this.clockValue.textContent = formatClock(state.prepRemaining);
      this.clock.classList.toggle('urgent', state.prepRemaining < 60);
      this.clock.classList.remove('night');
    } else {
      this.phaseLabel.textContent = state.night ? `NIGHT ${state.nightsSurvived + 1}` : `DAY ${state.nightsSurvived + 1}`;
      const cycleLeft = (1 - state.dayProgress) * CONFIG.dayLength;
      this.clockValue.textContent = formatClock(cycleLeft);
      this.clock.classList.toggle('night', state.night);
      this.clock.classList.remove('urgent');
    }

    const runway = foodRunwayMinutes(state);
    this.food.textContent = String(Math.floor(state.store.food));
    this.runway.textContent = runway === Infinity ? '(stable)' : `(${runway.toFixed(0)}m)`;
    this.foodStat.classList.toggle('low', runway < 4);
    this.scrap.textContent = String(Math.floor(state.store.scrap));
    this.meds.textContent = String(Math.floor(state.store.meds));

    const home = homeSurvivors(state);
    const rescued = state.survivors.filter((s) => s.status !== 'waiting').length;
    this.people.textContent = `${home.length}/${rescued}`;
    this.party.textContent = `${state.players.filter((candidate) => candidate.connected).length}/${state.players.length}`;
    this.threats.textContent = String(state.threats.length);
    this.wall.textContent =
      state.base.wallHp <= 0
        ? 'BREACHED'
        : `L${state.base.wallLevel} ${Math.round((state.base.wallHp / state.base.wallMaxHp) * 100)}%`;

    const hpPct = (player.hp / player.maxHp) * 100;
    this.hpFill.style.width = `${hpPct}%`;
    this.hpLabel.textContent = `HP ${Math.ceil(player.hp)}`;

    const cap = carryCapacity(player);
    const carried = carriedTotal(player);
    this.carryFill.style.width = `${(carried / cap) * 100}%`;
    this.carryLabel.textContent = `Pack ${carried} / ${cap}`;

    const counts: Record<JobId, number> = { forager: 0, builder: 0, guard: 0 };
    for (const s of home) counts[s.job] += 1;
    const foragersOut = home.filter(
      (s) =>
        s.job === 'forager' &&
        Math.hypot(s.pos.x - state.base.pos.x, s.pos.y - state.base.pos.y) >
          CONFIG.base.radiusTiles * CONFIG.tile,
    ).length;
    this.jobs.innerHTML =
      `<span>[1] Forage <b>${counts.forager}</b>${foragersOut > 0 ? `<em>${foragersOut} out</em>` : ''}</span>` +
      `<span>[2] Build <b>${counts.builder}</b></span>` +
      `<span>[3] Guard <b>${counts.guard}</b></span>`;

    this.prompt.textContent = player.prompt ?? '';

    const newest = state.log[0];
    if (newest && newest.at !== this.lastLogAt) {
      this.lastLogAt = newest.at;
      this.log.innerHTML = state.log
        .slice(0, 7)
        .map((e, i) => `<div class="${e.tone}" style="opacity:${(1 - i * 0.12).toFixed(2)}">${e.text}</div>`)
        .join('');
    }
  }
}
