import { LOCATIONS, type LocationId } from '../content/locations';
import { MODES, type ModeId } from '../content/modes';
import { seedFromString } from '../core/rng';

/** Everything chosen before the character creator. */
export interface RunChoice {
  mode: ModeId;
  threatId: string;
  locationId: LocationId;
  seed: number;
}

export function mountMenu(root: HTMLElement, onNext: (choice: RunChoice) => void): void {
  const sel = { mode: 'survival' as ModeId, threatId: 'zombie', locationId: 'village' as LocationId };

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
          <button class="primary" id="next">Next: make your character →</button>
          <button class="ghost" id="animation-debug">Animation debug</button>
          <input class="seed" id="seed" placeholder="seed (optional)" />
        </div>

        <div class="controls">
          <kbd>WASD</kbd> move &nbsp; <kbd>E</kbd> search / rescue / unload &nbsp;
          <kbd>Space</kbd> attack &nbsp; <kbd>R</kbd> reinforce walls &nbsp;
          <kbd>H</kbd> use meds<br />
          <kbd>1</kbd><kbd>2</kbd><kbd>3</kbd> reassign a survivor to forager / builder / guard (inside the base)<br />
          <kbd>T</kbd> fast-forward ×1 → ×4 → ×16 &nbsp; <kbd>P</kbd> pause &nbsp; scroll to zoom &nbsp; right-drag to rotate &nbsp; <kbd>C</kbd> re-centre the view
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
          sel.threatId = mode.threats[0]?.id ?? '';
        } else if (group === 'threat') sel.threatId = id;
        else if (group === 'location') sel.locationId = id as LocationId;
        render();
      });
    });

    root.querySelector<HTMLButtonElement>('#next')!.addEventListener('click', () => {
      const raw = root.querySelector<HTMLInputElement>('#seed')!.value.trim();
      onNext({
        mode: sel.mode,
        threatId: sel.threatId,
        locationId: sel.locationId,
        seed: raw ? seedFromString(raw) : Math.floor(Math.random() * 0xffffffff),
      });
    });
    root
      .querySelector<HTMLButtonElement>('#animation-debug')!
      .addEventListener('click', () => {
        window.location.href = '/poses.html?debug=1';
      });
  };

  render();
}
