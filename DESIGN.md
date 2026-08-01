# Design notes

## The one thing this prototype is testing

Does the food clock create a real dilemma? The base is safe, the loot is not,
and the food store falls whether or not you leave. If the answer is "you just
turtle" or "you just farm", the numbers in `src/game/config.ts` are wrong, not
the structure.

## Model

**Three modes** (`src/content/modes.ts`) are data, not code paths: each mode is a
list of playable species and a list of threat kinds. Nothing in the systems knows
the word "zombie". Adding the mammal or magical mode means filling in that data
plus whatever new rule that mode needs (water traversal for mermaids, flight for
fairies) — not forking the game loop.

**The base wall is abstract.** It is a circle of radius `base.radiusTiles` around
the base, with hit points, not tiles. Threats walk up to the perimeter and chew
on it; anything inside an intact perimeter cannot be targeted at all. When it
breaks they walk in and go for people. This was a deliberate change after the
first playtest: with a tile-walled compound, greedy-steering threats piled up
against the outside and the night was harmless.

**Threat and survivor travel use four-way grid A\*.** Routes share the same
ground/flying traversal rules as collision, follow tile-centre waypoints, and
consume large fast-forward movement budgets in short collision-safe steps.
Threats spawn on the base-connected region, so a valid route is guaranteed
rather than merely requested.

**Threat tactics are content data, not enemy-specific system branches.**
Swarmers claim different close positions around prey, hunters accelerate toward
and prioritize exposed survivors, and siege attackers telegraph heavier blows
before continuing after a breach. Every attack has a windup: leaving its reach
before the strike turns it into a miss. Anticipation and impact are separate
simulation events, and attack cadence preserves elapsed time under fast-forward.

**The map is guaranteed connected.** Trees are scattered before buildings are
stamped, so a doorway used to be able to open straight into a trunk and seal the
building — with the loot and any survivor inside it — off from the game.
`connectBuildings` in `world.ts` now clears a short path out of every doorway,
flood fills from the base, and for any door still cut off runs a 0-1 BFS (walking
through a tree costs 1, open ground costs 0) and fells only the trees on the
cheapest route back. Walls and water are never carved, so the fix cannot punch a
hole through someone's house. Checked over 60 seeds with no unreachable loot.

The generation guarantee and runtime pathfinder solve different problems:
generation ensures important places belong to the same walkable region, while
A* lets an actor actually follow that route.

**Jobs are the only base management.** Foragers make food (never enough alone),
builders repair the wall (costs scrap), guards shoot anything at the perimeter.
Three jobs is enough to make the assignment a real choice; more would be noise
until the loop is proven. Each job is physical: foragers travel to a nearby
gathering site and carry a batch home, builders take wall posts, and each guard
selects and damages one threat rather than contributing abstract damage to every
target in range. Guards shift between coarse perimeter sectors as a wave
approaches and claim targets with a penalty that naturally spreads several
guards across the front. Foragers are visibly counted as "out" in the job HUD
while exposed and automatically recall at nightfall, making their risk legible
without turning base jobs into off-screen night casualties.

## Why 3D was cheap here

The simulation never knew it was being drawn. Positions are pixels on a 2D tile
grid; the renderer divides by the tile size and treats game `y` as scene `z`.
Swapping the canvas renderer for a Three.js scene changed only `src/render/` and
`src/main.ts` — no system file moved. Keep it that way: **systems must not import
anything from `render/`** except the appearance type.

One exception, and it is deliberate: `Appearance` lives in `src/render/` and is
stored on `Setup` and `Survivor`. Appearance is save data, not rendering state,
so if it ever grows teeth (traits tied to looks) it should move to `content/`.

## The landscape

The presentation pass added terrain, planting, buildings, sky and props without
moving a single system file. Everything hangs off one rule:

**The simulation is flat and stays flat.** `Terrain.heightAt(x, z)` in
`src/render/terrain.ts` is a render-time lookup that decides where a character's
feet are drawn. Collision, steering and the connectivity guarantee never see it.
A hill can therefore never block anything — which is the whole reason terrain
was cheap to add.

Because a hill cannot block, it must not *hide* either. Two numbers enforce that
and they are gameplay numbers wearing art clothes:

- `RELIEF` — total peak-to-trough height over the map. Every seed is normalised
  to it, so no seed gets a mountain.
- `MAX_STEP` — the largest height change between neighbouring cells. A
  relaxation pass irons out anything steeper.

House pads and the base yard are stamped *level* after that relaxation, which
can leave their skirts too steep, so the relaxation runs a second time with the
levelled ground pinned via a `locked` mask. The base yard in particular must be
dead flat or the perimeter fight stops being readable.

**Buildings are no longer rendered from `Tile.Wall`.** The generator already
hands over each footprint as a rectangle with a door on it, so
`src/render/buildings.ts` builds real architecture from the rectangle — walls
assembled as solid columns between punched openings, a pitched roof with eaves
and a ridge, chimney, porch, decay. Tiles still do collision, untouched. The
door position now rides on `Building.door`; that is the only sim-side field the
whole pass added.

Roofs solved the old "you cannot see inside" problem by fading. A house is three
meshes: an opaque shell (plinth, floor, furniture), the walls, and the roof.
Standing inside drops the walls to 42% and the roof to 10% — the roof has to go
further than the walls, or the house reads as a bare slab with furniture on it
rather than a room you are in. That split is why interiors are worth furnishing.

All four walls fade, not just the near one. The camera can be swung with the
right mouse button, so there is no fixed camera-side wall to single out.

**Ponds are the only generator change.** Deliberately ponds and not a river:
`connectBuildings` is not allowed to carve water, so a watercourse across the
map could seal buildings off permanently. A convex blob away from the roads can
always be walked around, and any pond that lands inside the base yard is drained
when the yard is cleared. Checked over 40 seeds with no unreachable loot.

**Everything is instanced and merged.** A whole tree or house is one geometry
with its colours baked into vertices (`src/render/geo.ts`), so the entire map
draws in about 50 calls and ~180k triangles. Keep it that way: the fastest route
to a dead frame rate here is one material per part.

Grass tufts have their vertex normals forced to point up. Their real normals are
horizontal, so an overhead sun barely touches them and a meadow renders as dark
scratches on the ground. Their texture also has mipmaps disabled, because
averaging an alpha-cut blade with its transparent surroundings drops most texels
under the alpha test and the field turns to speckle.

The sky dome is only directly visible when you zoom out — the play camera pitch
is too steep to show it. Zooming past ~1.3 drops the pitch into a survey view
so the horizon comes into frame; the rest of the time the sky is still doing
work, driving the sun colour, the ambient, the exposure and the fog colour.

## Character creator

The creator is the feature the game is actually for, so it gets more surface than
the rest of the prototype.

`buildAvatar` in `src/render/avatar.ts` is the single source of truth — the
preview and the in-world character call it with the same data. Never fork it for
the preview, or the preview starts lying.

**Bodies are content, not code.** A `Species` in `src/content/modes.ts` carries a
`kind` (`human` / `cat` / `fairy` / `dragon`), which picks the model, plus its
stat multipliers. `Appearance` has one flat set of fields shared by every body,
and each body reinterprets a few of them: `shirt` is a top, a dress, a collar or
a belly; `hairColor` is hair on people and fairies, markings on cats and dragons.
This is why adding a body did not grow the type.

`SECTIONS` in `src/ui/creator.ts` decides which option groups a body shows and
what they are called. The creator DOM is built once and sections are hidden or
relabelled — do not rebuild it on every change, because each rebuild would create
another WebGL context for the preview and browsers cap those at about sixteen.

Room to grow without touching gameplay: more hair styles, markings and extras
(each is a list entry plus a few boxes), face options, and additional saved
character slots. The current account owns one persisted character profile.

## Flying

Flyers (`Species.flies`) hover, cross trees and water, and are still stopped by
building walls. It is one flag threaded into `isSolidAtPixel`, which is the whole
traversal-mask idea in its smallest useful form. A mermaid would be the mirror of
it — passable water, impassable land — and is the natural next use of the same
flag rather than a new system.

## Known rough edges

- Threats spawn at map edges and beeline; there is no sense of a front.
- Actors do not collide with or steer around one another, so a large wave can
  visually overlap even though every member has a valid route.
- Nothing to spend medicine on except healing yourself.
- Characters have body-specific attacks, unsynchronised idles and work/search
  poses. Threats stagger and topple; player and survivor deaths still have no
  bespoke animation, and death is one shared collapse rather than a per-species
  one. See `ANIMATION.md`, which owns this subject and its staged plan.
- Camera yaws on right-drag (`C` re-centres it) but pitch is not controllable.
  Pitch is fixed at play zoom and only drops when you zoom right out, where a
  roof can hide a character.
- Survivors do not trigger the roof fade — only the player does, so a survivor
  standing in a house is invisible until you walk in.
- No LOD and no culling beyond the frustum: planting is scattered over the whole
  map at load. Fine at 70×70, will need attention for the city.
- Survivors have no personality: no names on screen, no traits, no morale. They
  vary by body and look, and flyers travel like flyers, but nothing else about a
  survivor's species matters yet — a dragonling guard is no better than a fairy
  one. That is the obvious next place to put depth.
- The 10-minute prep is real time; most playtests will want ×4.
- Guard damage, attack windups and the larger wave curve have their first
  structural pass but still need playtest tuning together.

## Next steps, in the order they are worth doing

1. **Balance the food clock.** Play three runs. Numbers to move first:
   `foodPerSurvivorPerMin`, `forageFoodPerMin`, container amounts,
   `lootRichness`. Target: rescuing a survivor should feel like a real cost.
2. **Make nights readable.** A wave counter, direction-of-approach warning, and
   a "hold until dawn" bar. Right now you cannot tell how close you are to
   surviving the night.
3. **More creator content.** Cheapest win in the whole project: each new hair
   style, marking or extra is a list entry plus a few boxes in `avatar.ts`, and
   no gameplay is at risk. Additional saved character slots can come with it. Another
   body (bunny, wolf, robot) is roughly one `build*` function plus a species
   entry.
4. **Feedback pass.** Add player/survivor death reactions and combat audio.
   Attack, work, search, stagger and threat topples now cover the visual core.
   The animation half of this is done: characters are skinned meshes posed from
   a data-driven clip library, and attacks have a real wind-up with damage
   pinned to the clip's contact key. `ANIMATION.md` has what remains — geometry
   quality, secondary motion, a look-at layer and foot planting.
5. **Second location (city).** Reuses the generator with different constants;
   the real work is denser building layouts and tuning route pressure.
6. **Second mode (mammal).** The cheapest of the two remaining modes: same
   systems, no apocalypse, food loop only. It tests whether the mode data model
   actually holds.
7. **Run save/load.** Account-owned character customization persists, but an
   active shared run is currently lost when the server process restarts.

## Deliberately deferred

**Mermaid.** The model and the traversal flag are both easy now; the problem is
the village has almost no water, so a mermaid would spend the whole run stranded.
She needs a map built around water first — that is a location job, not a
character job.

**Threats that react to flyers.** Right now a hovering fairy is hit by ground
melee exactly like anyone else. It works, but if flying becomes the obvious pick
in playtests, the answer is a threat that can reach up, not nerfing the wings.
