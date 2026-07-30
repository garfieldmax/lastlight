# Lastlight

Prototype for a survival game. Ten minutes of quiet, then the apocalypse starts
and you keep a base of survivors alive.

Browser game, TypeScript + canvas, no engine and no runtime dependencies.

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

## The loop

1. **Prep (10 minutes).** No threats. Loot houses, rescue the survivors marked
   `!`, and haul it all back. Your pack is small, so it is many trips.
2. **Apocalypse.** Day/night cycle begins. Every night a wave arrives and
   attacks the base perimeter; each night is bigger than the last.
3. **The squeeze.** Survivors eat. Foragers never quite cover it, so the food
   store falls and you have to keep going back out — which is exactly when it is
   dangerous to be outside.

Death, or starving out, ends the run. There is no win condition yet; the score
is nights survived.

## What is and isn't built

Built: survival mode, village map, character choice, the full prep → night loop,
looting, rescuing, food economy, jobs, wall levels, three threat types.

Stubbed on purpose: mammal and magical modes, and the city/forest maps. They are
declared as data in `src/content/` and appear locked in the menu, so the shape of
the content is fixed even though only one branch is playable.

See [DESIGN.md](DESIGN.md) for the model and the next steps.

## Layout

```
src/
  content/     modes, species, threats, locations — pure data
  core/        rng, input, math helpers
  game/        state, config (every tunable number), world generation
    systems/   player, survivors, threats, base — one file per system
  render/      canvas renderer
  ui/          menu and HUD (plain DOM over the canvas)
```

`src/game/config.ts` holds all the balance numbers in one object. Start there.
