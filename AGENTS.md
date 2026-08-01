# Lastlight — working notes for agents

Browser survival prototype. TypeScript + Three.js + Vite, no art assets: every
model is generated in code.

**This file is the authoritative one for agents.** `CLAUDE.md` only imports it —
put changes here, never there.

`README.md` is for players. `DESIGN.md` is why the game is shaped this way and
what to build next. `ANIMATION.md` is how characters are built and posed, why
the rig is procedural rather than imported, and what the next animation step is;
read it before touching `src/render/avatar.ts` or `src/render/threatModel.ts`.
This file is how to work on it without breaking things.

## This is a prototype. Do not preserve the scaffolding

Read this before planning any change, because it is the single biggest source of
wasted effort here.

Nothing in this repo is load-bearing. There are no users, no releases, no
published API and no save format to migrate. Most of what exists is v0
scaffolding written to get something on screen — it is semi-working by design,
and "how it currently behaves" is not a specification. It is a first draft.

So when a change is asked for, build the thing that is actually right and delete
what it replaces. Specifically, do **not**:

- keep a scaffold's shape, signature or file layout just because it is there
- add an adapter, shim, flag or `legacy*` path bridging the old and the new
- write a test that pins existing behaviour to prove nothing moved
- leave a superseded function alive because something still calls it — update
  the caller, or delete both
- describe a rewrite in the docs as a compatibility-preserving refactor

**"Implement X" means design X properly to the spec, not fit X into whatever v0
left behind.** Removing the old version is part of the job, not a follow-up.

Two things this does *not* license. The **architecture rules** below are real
constraints, not scaffolding — they are what keeps the frame rate and the
generator's guarantees intact. And the **verification tools** are the safety
net that makes aggressive rewriting safe: `npm run check` passing is the bar for
"still works", and it is a sufficient one. Do not add more tests to feel safer
about a rewrite; run the ones that exist and read the images.

## Commands

```bash
npm run dev        # Node + ws API and Vite client
npm run typecheck  # tsc --noEmit, covers src/ and tools/
npm run server-test # invite auth + two-player WebSocket + persistence integration
npm run ai-smoke   # deterministic navigation + worker/combat simulation checks
npm run smoke      # headless world check, 40 seeds (npm run smoke 5 for a quick one)
npm run shots      # screenshots the real game in a real GL context -> .shots/
npm run poses      # rig contact sheets, every body x every action -> .shots/poses/
npm run check      # typecheck + ai-smoke + smoke + shots + poses
npm run build      # typecheck + production build
```

## Verifying your work

**Typecheck is not verification.** This is a renderer: almost everything that
goes wrong — a shader that will not compile, geometry in the wrong place, a
material that renders black — compiles perfectly. Four tools exist so you do not
have to hand-roll a harness every time:

**`npm run ai-smoke`** checks A* routing, ground/flying traversal, large
fast-forward movement steps, intact-wall containment, generated survivor routes,
forage/recall and builder cycles, individual guard targeting, and combat cadence
across time scales. Run it after touching navigation, movement, survivor jobs or
threat AI.

**`npm run server-test`** starts the real Node HTTP/WebSocket stack on an
ephemeral port with an isolated SQLite database. It checks owner login, invited
account creation, two authenticated room members, authoritative movement and
profile persistence across a server restart. Run it after touching `server/`,
`src/net/`, account UI or multiplayer state ownership.

**`npm run smoke`** builds a world and every render subsystem for 40 seeds under
Node with a DOM shim (`tools/dom-shim.ts`). It asserts terrain relief and slope
stay inside the budget exported from `src/render/terrain.ts`, the base yard is
level, every loot container is still reachable on foot, and triangle and
draw-call counts have not run away. Run it after touching terrain, world
generation, or anything instanced.

**`npm run shots`** starts Vite in-process, drives headless Chrome through the
menu and creator into a real run, and writes two representative PNGs to
`.shots/`: the creator and multiplayer lobby, a daylight world overview, and a
close night fight containing every threat type and avatar body. **Then read the
PNGs.** It fails the run on any browser console error, which is the only way to
catch a broken shader.

Run `shots` after any change under `src/render/`, and actually look at the
images — the last pass had three bugs that every automated check passed:
grass rendering as black scribbles, tufts speckling away, and a deprecated
shadow type silently downgrading. All three were obvious in a screenshot.

The main-menu **Animation debug** wall is the authoritative visual debugger for
motion: it runs the current `buildAvatar` / `buildThreatModel` code continuously.
Use it to judge timing and transitions.

**`npm run poses`** captures those same current builders across fixed phases of
every action — idle, walk, attack, search, work, hurt, die — as a grid, one
PNG per sheet in `.shots/poses/`. Seven columns per sheet is coarse: it samples
the attack at 0.00, 0.17, 0.33 and so on, so a defect that lives inside one key
interval can hide between two columns. If you are chasing one, narrow the
action's `frame(t)` range in `src/poses.ts` and re-run. **Never inspect a pre-existing pose PNG as
evidence. Run `npm run poses` first, then read the newly generated PNGs and its
`manifest.json`.** Each image includes the current source fingerprint so stale
artifacts are recognizable. Run it after touching `avatar.ts`, `clips.ts`,
`threatModel.ts` or anything that poses them. See `ANIMATION.md`.

It is deterministic because `AvatarAnimation` is a pure pose-parameter struct —
nothing inside `animateAvatar` reads a clock. Keep it that way: the moment a
pose depends on wall time, the sheets start flickering between runs and stop
being comparable.

`tools/shots.ts` and `tools/poses.ts` need Chrome or Edge, and share their
browser scaffolding in `tools/browser.ts`. Set `CHROME_PATH` if it is somewhere
unusual. They use SwiftShader, so they work with no GPU and in CI.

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

**A character is a skinned mesh, not a tree of meshes.** The same one-material
rule applies to bodies: parts are authored in the local space of the bone that
carries them, baked into the skeleton's rest pose and merged with their colours
in the vertices. Weights are rigid — every vertex 1.0 on a single bone — which
makes skinning exactly equivalent to parenting the part to that bone. Adding a
body part means adding a `Part` to the rig, not a `Mesh` to a group; the only
things that stay separate are what genuinely cannot merge (translucent wings,
unlit effects, and held items, which have to be hideable). The night-combat
frame was 362 draw calls before this and is 142 after. `ANIMATION.md` has the
full picture.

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
- **Whitening `material.color` does nothing to a vertex-coloured mesh.** It
  multiplies against the vertex colours, so it is the identity. The avatar hit
  flash is a `uTint` uniform injected into the material instead, driven by
  `Avatar.setTint`; the parasite and robot still use per-part materials and the
  older `tintable` path. `threats-hurt` in the pose sheets covers both.
- **A skinned mesh's bounding sphere is measured in the bind pose** and nothing
  recomputes it when a bone moves, so a wide swing at the edge of the screen can
  cull a character that is still visible. `avatar.ts` pads the radius.
- **Merging translucent parts fixes their blend order.** The renderer sorts
  separate objects back-to-front as the camera orbits; a merged mesh is stuck
  with whatever order the vertex buffer has. Wings are kept one mesh per side
  for this reason. The rest of the rig gotchas live in `ANIMATION.md`.

## Camera

Fixed pitch at play zoom. Zoom past ~1.3 and the pitch drops into a survey view
that shows the horizon and sky. Right-drag orbits, `C` eases the yaw back to
north (`ORBIT_SENSITIVITY` in `src/render/scene.ts` tunes the drag).

Because the camera rotates, movement is screen-relative: `Input.viewYaw` is set
from the renderer each frame in `main.ts` and `Input.axis()` rotates the raw
keys. That is the only place camera orientation touches gameplay — keep it that
way. It is also why *all four* walls of a house fade when you step inside, not
just the one that used to face the camera.
