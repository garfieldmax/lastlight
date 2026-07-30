# Lastlight — working notes for agents

Browser survival prototype. TypeScript + Three.js + Vite, no art assets: every
model is generated in code.

`README.md` is for players. `DESIGN.md` is why the game is shaped this way and
what to build next. This file is how to work on it without breaking things.

## Commands

```bash
npm run dev        # vite dev server
npm run typecheck  # tsc --noEmit, covers src/ and tools/
npm run ai-smoke   # deterministic navigation + worker/combat simulation checks
npm run smoke      # headless world check, 40 seeds (npm run smoke 5 for a quick one)
npm run shots      # screenshots the real game in a real GL context -> .shots/
npm run check      # typecheck + ai-smoke + smoke + shots
npm run build      # typecheck + production build
```

## Verifying your work

**Typecheck is not verification.** This is a renderer: almost everything that
goes wrong — a shader that will not compile, geometry in the wrong place, a
material that renders black — compiles perfectly. Three tools exist so you do not
have to hand-roll a harness every time:

**`npm run ai-smoke`** checks A* routing, ground/flying traversal, large
fast-forward movement steps, intact-wall containment, generated survivor routes,
forage/recall and builder cycles, individual guard targeting, and combat cadence
across time scales. Run it after touching navigation, movement, survivor jobs or
threat AI.

**`npm run smoke`** builds a world and every render subsystem for 40 seeds under
Node with a DOM shim (`tools/dom-shim.ts`). It asserts terrain relief and slope
stay inside the budget exported from `src/render/terrain.ts`, the base yard is
level, every loot container is still reachable on foot, and triangle and
draw-call counts have not run away. Run it after touching terrain, world
generation, or anything instanced.

**`npm run shots`** starts Vite in-process, drives headless Chrome through the
menu and creator into a real run, and writes two representative PNGs to
`.shots/`: a daylight world overview and a close night fight containing every
threat type and avatar body. **Then read the PNGs.** It fails the run on any
browser console error, which is the only way to catch a broken shader.

Run `shots` after any change under `src/render/`, and actually look at the
images — the last pass had three bugs that every automated check passed:
grass rendering as black scribbles, tufts speckling away, and a deprecated
shadow type silently downgrading. All three were obvious in a screenshot.

`tools/shots.ts` needs Chrome or Edge. Set `CHROME_PATH` if it is somewhere
unusual. It uses SwiftShader, so it works with no GPU and in CI.

## Architecture rules

**Systems must not import from `src/render/`.** The simulation is 2D pixels on a
tile grid and does not know it is being drawn. The one allowed exception is the
`Appearance` type, which is save data.

**Terrain is render-only.** `Terrain.heightAt(x, z)` decides where feet are
drawn. Collision, steering and the connectivity guarantee never see it, so a
hill can never block anything — and must never *hide* anything either. `RELIEF`
and `MAX_STEP` in `src/render/terrain.ts` are the budget that keeps threats
visible from the fixed camera; they are gameplay numbers, and `smoke` asserts
against them.

**`src/game/config.ts` holds every tunable number.** Balance changes go there,
not scattered through systems.

**One material per object type, never per part.** A whole tree or house is one
merged geometry with colours baked into vertices (`src/render/geo.ts`), drawn
instanced. The map renders in ~50 draw calls; the fastest way to kill the frame
rate is to stop doing this. `smoke` will shout if draw calls climb.

**`buildAvatar` in `src/render/avatar.ts` is the single source of truth** for
characters. The creator preview and the in-world model call it with the same
data. Never fork it, or the preview starts lying.

## Render gotchas already paid for

Do not rediscover these:

- **Alpha-tested foliage needs its normals forced upward.** A cross-quad's true
  normals are horizontal, so an overhead sun barely touches it and a meadow
  renders as dark scratches on the ground.
- **Alpha-tested textures need `generateMipmaps = false`.** Averaging a cut-out
  blade with its transparent surroundings drops most texels under the alpha test
  and the field turns to speckle.
- **`onBeforeCompile` needs `customProgramCacheKey`.** Otherwise three can hand
  the material a program compiled for a different material with the same
  parameters, and the injection silently does nothing.
- **`PCFSoftShadowMap` is deprecated** in this version of three and silently
  falls back to `PCFShadowMap`.
- **Terrain stamp order matters.** Level pads and the base yard are stamped
  *after* the slope relaxation, so the relaxation runs a second time with the
  levelled ground pinned by a `locked` mask. Skipping that leaves visible steps
  at the skirts.
- **Do not add water the generator can be cut off by.** `connectBuildings` never
  carves water, so a river across the map can seal buildings — and their loot —
  away permanently. Ponds are convex and avoidable, which is why they are ponds.

## Camera

Fixed pitch at play zoom. Zoom past ~1.3 and the pitch drops into a survey view
that shows the horizon and sky. Right-drag orbits, `C` eases the yaw back to
north (`ORBIT_SENSITIVITY` in `src/render/scene.ts` tunes the drag).

Because the camera rotates, movement is screen-relative: `Input.viewYaw` is set
from the renderer each frame in `main.ts` and `Input.axis()` rotates the raw
keys. That is the only place camera orientation touches gameplay — keep it that
way. It is also why *all four* walls of a house fade when you step inside, not
just the one that used to face the camera.
