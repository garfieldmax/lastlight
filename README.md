# Lastlight

Prototype for a survival game. Ten minutes of quiet, then the apocalypse starts
and you keep a base of survivors alive.

Browser game, 3D, TypeScript + Three.js. Blocky low-poly look; everything is
built from boxes in code, so there are no art assets to manage yet.

## Run it

```bash
npm install
```

```bash
npm run dev
```

Then open http://localhost:5180.

## Controls

| Key | Action |
| --- | --- |
| `WASD` / arrows | Move |
| `E` | Hold to search a container · press to rescue a survivor · press to unload inside the base |
| `Space` | Attack |
| `R` | Reinforce the walls (costs scrap), inside the base |
| `H` | Use medicine, inside the base |
| `1` `2` `3` | Reassign one survivor to forager / builder / guard, inside the base |
| `T` | Fast-forward ×1 → ×4 → ×16 |
| `P` | Pause |
| Scroll wheel | Zoom. Zoom right out and the camera drops into a survey view of the landscape |
| Right-drag | Swing the camera around. Movement stays screen-relative, so `W` is always "away from you" |
| `C` | Swing the view back to north |

The same speed and pause controls sit in the top bar next to the clock, so you
do not have to remember the keys.

## Character creator

Before a run you build your character on a turntable. Drag the preview to spin
them, "Walk" makes them walk on the spot, "Surprise me" rolls a random look.

Six bodies, and the body you pick is also your stats:

| Body | Plays like | Special |
| --- | --- | --- |
| Human | Balanced | — |
| Runner | Fast, small pack, weak hit | — |
| Hauler | Slow, huge pack, strong hit | — |
| **Flying Cat** | Quick, small pack | Flies over trees and water |
| **Fairy** | Fastest on the map, tiniest pack | Flies over trees and water |
| **Dragonling** | Slow, big pack, hits hardest | Too heavy to fly — it's a hatchling |

The options change with the body, because a cat has no trousers:

- **Everyone** — eye colour, an extra (cap, glasses, headband, backpack, scarf)
  with its own colour, height and build sliders, and a name.
- **Human** — skin, hair style and colour, top, bottoms.
- **Fairy** — skin, hair style and colour, dress, wing shape and colour.
- **Flying Cat** — fur colour, markings (solid, stripes, patches, tuxedo,
  spots) with their own colour, collar, wing shape and colour.
- **Dragonling** — scale colour, markings, belly colour, wing shape and colour.

Flying is real: flyers hover above the ground and cross trees and water that
everyone else has to walk around. Building walls still stop them, so you still
have to find the door.

The preview and the in-game character are built by the same function
(`src/render/avatar.ts`), so what you make is exactly what you play.

Survivors are drawn from the same pool of bodies, so the people you rescue are a
mix of humans, flying cats, fairies and dragonlings, each with a randomised look.
Ones that fly follow you over trees instead of trailing round them.

## The loop

1. **Prep (10 minutes).** No threats. Loot houses, rescue the survivors marked
   `!`, and haul it all back. Your pack is small, so it is many trips.
2. **Apocalypse.** Day/night cycle begins. Every night a wave arrives and
   attacks the base perimeter; each night is bigger than the last.
3. **The squeeze.** Survivors eat. Foragers never quite cover it, so the food
   store falls and you have to keep going back out — which is exactly when it is
   dangerous to be outside. The job bar marks foragers who are out gathering;
   they automatically return to the base at nightfall.

Death, or starving out, ends the run. There is no win condition yet; the score
is nights survived.

## What is and isn't built

Built: survival mode, village map, character choice, the full prep → night loop,
looting, rescuing, physical survivor jobs, wall levels, three distinct threat
tactics, and live wave counts.

Stubbed on purpose: mammal and magical modes, and the city/forest maps. They are
declared as data in `src/content/` and appear locked in the menu, so the shape of
the content is fixed even though only one branch is playable.

See [DESIGN.md](DESIGN.md) for the model and the next steps.

## Layout

```
src/
  content/     modes, species, threats, locations — pure data
  core/        rng, seeded noise, input, math helpers
  game/        state, config, world generation, shared grid navigation
    systems/   player, survivors, threats, base — one file per system
  render/      scene (orchestrator), terrain, sky, flora, buildings,
               compound, props, geo (shared model kit), palette (all colour),
               appearance + avatar (the box model), threat models, preview
  ui/          menu, character creator, HUD — plain DOM over the canvas
tools/         ai-smoke (simulation), smoke (world), shots (real rendering)
```

Game logic stays 2D: positions are `x`/`y` in pixels and collision is done
against the tile grid. The renderer maps that onto the scene (`x, 0, y` in tile
units). That is why going 3D did not touch a single system file.

`src/game/config.ts` holds all the balance numbers in one object. Start there.

## Checks

```bash
npm run check
```

Typecheck, deterministic navigation/job simulation (`npm run ai-smoke`), a
headless 40-seed world check (`npm run smoke`), then screenshots of the real
game in a real GL context (`npm run shots`, writes to `.shots/`). The screenshots
need Chrome or Edge installed; set `CHROME_PATH` if it is somewhere unusual.
