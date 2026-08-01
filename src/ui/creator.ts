import type { BodyKind, Mode } from '../content/modes';
import { Rng } from '../core/rng';
import {
  ACCESSORIES,
  CLOTHING_COLORS,
  CREATURE_COLORS,
  EYE_COLORS,
  HAIR_COLORS,
  HAIR_STYLES,
  PATTERNS,
  SKIN_TONES,
  WING_COLORS,
  WING_STYLES,
  adaptToKind,
  defaultAppearance,
  randomAppearance,
  type Accessory,
  type Appearance,
  type HairStyle,
  type Pattern,
  type WingStyle,
} from '../render/appearance';
import { AvatarPreview } from '../render/preview';

export interface CreatorResult {
  speciesId: string;
  appearance: Appearance;
}

export interface CreatorHandle {
  open(mode: Mode, initial?: CreatorResult): void;
  close(): void;
}

type SectionId =
  | 'skin' | 'hair' | 'markings' | 'eyes' | 'shirt' | 'pants' | 'wings' | 'extra' | 'size';

/** Which option groups each body shows, and what they are called on that body. */
const SECTIONS: Record<BodyKind, Partial<Record<SectionId, string>>> = {
  human: { skin: 'Skin', hair: 'Hair', eyes: 'Eyes', shirt: 'Top', pants: 'Bottoms', extra: 'Extra', size: 'Size' },
  fairy: { skin: 'Skin', hair: 'Hair', eyes: 'Eyes', shirt: 'Dress', wings: 'Wings', extra: 'Extra', size: 'Size' },
  cat: { skin: 'Fur', markings: 'Markings', eyes: 'Eyes', shirt: 'Collar', wings: 'Wings', extra: 'Extra', size: 'Size' },
  dragon: { skin: 'Scales', markings: 'Markings', eyes: 'Eyes', shirt: 'Belly', wings: 'Little wings', extra: 'Extra', size: 'Size' },
};

const RANDOM_NAMES = ['Wren', 'Juno', 'Pip', 'Sable', 'Momo', 'Fern', 'Rue', 'Kit', 'Bee', 'Ash'];

export function mountCreator(
  root: HTMLElement,
  onBack: () => void,
  onBegin: (result: CreatorResult) => void,
): CreatorHandle {
  let appearance = defaultAppearance();
  let speciesId = '';
  let mode: Mode | null = null;
  let preview: AvatarPreview | null = null;

  const swatches = (key: keyof Appearance, colors: readonly string[], palette?: string): string =>
    `<div class="swatches"${palette ? ` data-palette="${palette}"` : ''}>${colors
      .map(
        (c) =>
          `<button class="swatch" data-key="${key}" data-value="${c}" style="--sw:${c}" title="${c}"></button>`,
      )
      .join('')}</div>`;

  const chips = (key: keyof Appearance, items: { id: string; label: string }[]): string =>
    `<div class="chips">${items
      .map((i) => `<button class="chip" data-key="${key}" data-value="${i.id}">${i.label}</button>`)
      .join('')}</div>`;

  const section = (id: SectionId, inner: string): string =>
    `<section data-section="${id}"><h2></h2>${inner}</section>`;

  const build = (): void => {
    const bodies = mode?.species ?? [];
    root.innerHTML = `
      <div class="creator-inner">
        <header class="creator-head">
          <h1>Make your character</h1>
          <p>Drag them to turn them around.</p>
        </header>

        <div class="creator-grid">
          <div class="preview-pane">
            <canvas id="preview-canvas"></canvas>
            <div class="preview-controls">
              <button class="ghost" data-act="spin">Spin: on</button>
              <button class="ghost" data-act="walk">Walk: off</button>
              <button class="ghost" data-act="random">🎲 Surprise me</button>
            </div>
            <label class="name-field">
              <span>Name</span>
              <input id="char-name" maxlength="14" />
            </label>
          </div>

          <div class="options-pane">
            <section data-section="body">
              <h2>Body</h2>
              <div class="chips">
                ${bodies
                  .map(
                    (s) =>
                      `<button class="chip wide" data-key="species" data-value="${s.id}">
                         <b>${s.name}</b>
                         <small>spd ×${s.speed} · carry ×${s.carry} · dmg ×${s.might}</small>
                         ${s.trait ? `<small class="trait">${s.trait}</small>` : ''}
                       </button>`,
                  )
                  .join('')}
              </div>
            </section>

            ${section('skin', swatches('skin', SKIN_TONES, 'human') + swatches('skin', CREATURE_COLORS, 'creature'))}
            ${section('hair', chips('hair', HAIR_STYLES) + swatches('hairColor', HAIR_COLORS))}
            ${section('markings', chips('pattern', PATTERNS) + swatches('hairColor', HAIR_COLORS))}
            ${section('eyes', swatches('eyes', EYE_COLORS))}
            ${section('shirt', swatches('shirt', CLOTHING_COLORS))}
            ${section('pants', swatches('pants', CLOTHING_COLORS))}
            ${section('wings', chips('wings', WING_STYLES) + swatches('wingColor', WING_COLORS))}
            ${section('extra', chips('accessory', ACCESSORIES) + swatches('accessoryColor', CLOTHING_COLORS))}
            ${section(
              'size',
              `<label class="slider"><span>Height</span>
                 <input type="range" data-slider="height" min="0.82" max="1.18" step="0.01" />
               </label>
               <label class="slider"><span>Build</span>
                 <input type="range" data-slider="build" min="0.82" max="1.25" step="0.01" />
               </label>`,
            )}
          </div>
        </div>

        <footer class="creator-foot">
          <button class="ghost" data-act="back">← Back</button>
          <button class="primary" data-act="begin">Begin</button>
        </footer>
      </div>
    `;

    const canvas = root.querySelector<HTMLCanvasElement>('#preview-canvas')!;
    preview = new AvatarPreview(canvas);
    preview.setAppearance(appearance);
    preview.start();

    const nameInput = root.querySelector<HTMLInputElement>('#char-name')!;
    nameInput.addEventListener('input', () => {
      appearance.name = nameInput.value || 'Nameless';
    });

    root.querySelectorAll<HTMLInputElement>('[data-slider]').forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.slider as 'height' | 'build';
        appearance[key] = Number(input.value);
        preview?.setAppearance(appearance);
      });
    });

    root.querySelector('.options-pane')!.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-key]');
      if (!btn) return;
      const key = btn.dataset.key!;
      const value = btn.dataset.value!;
      if (key === 'species') selectSpecies(value);
      else {
        if (key === 'hair') appearance.hair = value as HairStyle;
        else if (key === 'accessory') appearance.accessory = value as Accessory;
        else if (key === 'pattern') appearance.pattern = value as Pattern;
        else if (key === 'wings') appearance.wings = value as WingStyle;
        else (appearance as unknown as Record<string, string>)[key] = value;
        syncSelections();
        preview?.setAppearance(appearance);
      }
    });

    root.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.act;
        if (act === 'spin') btn.textContent = `Spin: ${preview!.toggleSpin() ? 'on' : 'off'}`;
        else if (act === 'walk') btn.textContent = `Walk: ${preview!.toggleWalk() ? 'on' : 'off'}`;
        else if (act === 'random') randomize();
        else if (act === 'back') onBack();
        else if (act === 'begin') onBegin({ speciesId, appearance: { ...appearance } });
      });
    });

    applyKind();
    syncInputs();
  };

  const selectSpecies = (id: string): void => {
    const species = mode?.species.find((s) => s.id === id);
    if (!species) return;
    speciesId = id;
    appearance = adaptToKind(appearance, species.kind);
    applyKind();
    preview?.setAppearance(appearance);
  };

  /** Show only the option groups this body has, under this body's names. */
  const applyKind = (): void => {
    const wanted = SECTIONS[appearance.kind];
    root.querySelectorAll<HTMLElement>('[data-section]').forEach((el) => {
      const id = el.dataset.section as SectionId | 'body';
      if (id === 'body') return;
      const label = wanted[id];
      el.hidden = !label;
      const heading = el.querySelector('h2');
      if (heading && label) heading.textContent = label;
    });

    const humanish = appearance.kind === 'human' || appearance.kind === 'fairy';
    root.querySelectorAll<HTMLElement>('[data-palette]').forEach((el) => {
      el.hidden = el.dataset.palette !== (humanish ? 'human' : 'creature');
    });

    syncSelections();
  };

  const randomize = (): void => {
    const rng = new Rng(Date.now() & 0xffffffff);
    appearance = randomAppearance(rng, rng.pick(RANDOM_NAMES), appearance.kind);
    applyKind();
    syncInputs();
    preview?.setAppearance(appearance);
  };

  const syncInputs = (): void => {
    const nameInput = root.querySelector<HTMLInputElement>('#char-name');
    if (nameInput) nameInput.value = appearance.name;
    root.querySelectorAll<HTMLInputElement>('[data-slider]').forEach((input) => {
      const key = input.dataset.slider as 'height' | 'build';
      input.value = String(appearance[key]);
    });
  };

  const syncSelections = (): void => {
    root.querySelectorAll<HTMLElement>('[data-key]').forEach((el) => {
      const key = el.dataset.key!;
      const value = el.dataset.value!;
      const current =
        key === 'species' ? speciesId : String((appearance as unknown as Record<string, unknown>)[key]);
      el.classList.toggle('selected', current === value);
    });
  };

  return {
    open(nextMode: Mode, initial?: CreatorResult): void {
      mode = nextMode;
      if (initial) {
        speciesId = initial.speciesId;
        appearance = { ...initial.appearance };
      }
      const species =
        nextMode.species.find((s) => s.id === speciesId) ?? nextMode.species[0];
      speciesId = species?.id ?? '';
      if (species) appearance = adaptToKind(appearance, species.kind);
      root.hidden = false;
      build();
    },
    close(): void {
      preview?.dispose();
      preview = null;
      root.hidden = true;
      root.innerHTML = '';
    },
  };
}
