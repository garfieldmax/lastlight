import { LOCATIONS, type LocationId } from '../content/locations';
import { MODES, type ModeId } from '../content/modes';
import { seedFromString } from '../core/rng';
import type { Setup } from '../game/types';

interface Selection {
  mode: ModeId;
  speciesId: string;
  threatId: string;
  locationId: LocationId;
}

export function mountMenu(root: HTMLElement, onStart: (setup: Setup) => void): void {
  const sel: Selection = {
    mode: 'survival',
    speciesId: 'human',
    threatId: 'zombie',
    locationId: 'village',
  };

  const render = (): void => {
    const mode = MODES.find((m) => m.id === sel.mode)!;
    root.innerHTML = `
      <div class="menu-inner">
        <h1>Lastlight</h1>
        <p class="tagline">Ten minutes until the apocalypse begins. Spend them well.</p>

        <h2>Mode</h2>
        <div class="cards" data-group="mode">
          ${MODES.map(
            (m) => `
            <button class="card ${sel.mode === m.id ? 'selected' : ''}" data-id="${m.id}" ${m.playable ? '' : 'disabled'}>
              <strong>${m.name}</strong>
              <small>${m.blurb}</small>
              ${m.playable ? '' : '<div class="locked">LOCKED</div>'}
            </button>`,
          ).join('')}
        </div>

        <h2>Character</h2>
        <div class="cards" data-group="species">
          ${mode.species
            .map(
              (s) => `
            <button class="card ${sel.speciesId === s.id ? 'selected' : ''}" data-id="${s.id}">
              <strong>${s.name}</strong>
              <small>${s.blurb}</small>
              <small>spd ×${s.speed} · carry ×${s.carry} · dmg ×${s.might}</small>
            </button>`,
            )
            .join('')}
        </div>

        <h2>What is coming</h2>
        <div class="cards" data-group="threat">
          ${mode.threats
            .map(
              (t) => `
            <button class="card ${sel.threatId === t.id ? 'selected' : ''}" data-id="${t.id}">
              <strong>${t.name}</strong>
              <small>${t.blurb}</small>
            </button>`,
            )
            .join('')}
        </div>

        <h2>Location</h2>
        <div class="cards" data-group="location">
          ${LOCATIONS.map(
            (l) => `
            <button class="card ${sel.locationId === l.id ? 'selected' : ''}" data-id="${l.id}" ${l.playable ? '' : 'disabled'}>
              <strong>${l.name}</strong>
              <small>${l.blurb}</small>
              ${l.playable ? '' : '<div class="locked">LOCKED</div>'}
            </button>`,
          ).join('')}
        </div>

        <div class="start-row">
          <button class="primary" id="start">Begin</button>
          <input class="seed" id="seed" placeholder="seed (optional)" />
        </div>

        <div class="controls">
          <kbd>WASD</kbd> move &nbsp; <kbd>E</kbd> search / rescue / unload &nbsp;
          <kbd>Space</kbd> attack &nbsp; <kbd>R</kbd> reinforce walls &nbsp;
          <kbd>H</kbd> use meds<br />
          <kbd>1</kbd><kbd>2</kbd><kbd>3</kbd> reassign a survivor to forager / builder / guard (inside the base)<br />
          <kbd>T</kbd> fast-forward ×1 → ×4 → ×16 &nbsp; <kbd>P</kbd> pause
        </div>
      </div>
    `;

    root.querySelectorAll<HTMLButtonElement>('.card').forEach((btn) => {
      btn.addEventListener('click', () => {
        const group = btn.parentElement?.getAttribute('data-group');
        const id = btn.getAttribute('data-id')!;
        if (group === 'mode') {
          const mode = MODES.find((m) => m.id === (id as ModeId))!;
          sel.mode = id as ModeId;
          sel.speciesId = mode.species[0]?.id ?? '';
          sel.threatId = mode.threats[0]?.id ?? '';
        } else if (group === 'species') sel.speciesId = id;
        else if (group === 'threat') sel.threatId = id;
        else if (group === 'location') sel.locationId = id as LocationId;
        render();
      });
    });

    root.querySelector<HTMLButtonElement>('#start')!.addEventListener('click', () => {
      const raw = root.querySelector<HTMLInputElement>('#seed')!.value.trim();
      onStart({
        mode: sel.mode,
        speciesId: sel.speciesId,
        threatId: sel.threatId,
        locationId: sel.locationId,
        seed: raw ? seedFromString(raw) : Math.floor(Math.random() * 0xffffffff),
      });
    });
  };

  render();
}
