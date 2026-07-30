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

**Threat AI is greedy steering plus a sidestep**, not pathfinding. It works in
open village streets. It will look stupid in the city map. Grid A* is the fix and
it is not written yet.

**The map is guaranteed connected.** Trees are scattered before buildings are
stamped, so a doorway used to be able to open straight into a trunk and seal the
building — with the loot and any survivor inside it — off from the game.
`connectBuildings` in `world.ts` now clears a short path out of every doorway,
flood fills from the base, and for any door still cut off runs a 0-1 BFS (walking
through a tree costs 1, open ground costs 0) and fells only the trees on the
cheapest route back. Walls and water are never carved, so the fix cannot punch a
hole through someone's house. Checked over 60 seeds with no unreachable loot.

This is a generation-time guarantee, not runtime pathfinding: a route exists, but
threats still steer greedily along it.

**Jobs are the only base management.** Foragers make food (never enough alone),
builders repair the wall (costs scrap), guards shoot anything at the perimeter.
Three jobs is enough to make the assignment a real choice; more would be noise
until the loop is proven.

## Why 3D was cheap here

The simulation never knew it was being drawn. Positions are pixels on a 2D tile
grid; the renderer divides by the tile size and treats game `y` as scene `z`.
Swapping the canvas renderer for a Three.js scene changed only `src/render/` and
`src/main.ts` — no system file moved. Keep it that way: **systems must not import
anything from `render/`** except the appearance type.

One exception, and it is deliberate: `Appearance` lives in `src/render/` and is
stored on `Setup` and `Survivor`. Appearance is save data, not rendering state,
so if it ever grows teeth (traits tied to looks) it should move to `content/`.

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
(each is a list entry plus a few boxes), face options, and saving favourite
characters to `localStorage`.

## Flying

Flyers (`Species.flies`) hover, cross trees and water, and are still stopped by
building walls. It is one flag threaded into `isSolidAtPixel`, which is the whole
traversal-mask idea in its smallest useful form. A mermaid would be the mirror of
it — passable water, impassable land — and is the natural next use of the same
flag rather than a new system.

## Known rough edges

- No pathfinding (above).
- Threats spawn at map edges and beeline; there is no sense of a front.
- Nothing to spend medicine on except healing yourself.
- Animation is one walk cycle and a bob. No attack swing, no death, no idle.
- Buildings have no roofs (so you can see inside from the camera angle) and no
  interior clutter.
- Camera is fixed-angle and only zooms; it cannot be rotated.
- Survivors have no personality: no names on screen, no traits, no morale. They
  vary by body and look, and flyers travel like flyers, but nothing else about a
  survivor's species matters yet — a dragonling guard is no better than a fairy
  one. That is the obvious next place to put depth.
- The 10-minute prep is real time; most playtests will want ×4.
- Guards are strong: four of them wipe a five-threat wave before it does much.
  That is a balance number (`jobs.guardDps`), not a design decision.

## Next steps, in the order they are worth doing

1. **Balance the food clock.** Play three runs. Numbers to move first:
   `foodPerSurvivorPerMin`, `forageFoodPerMin`, container amounts,
   `lootRichness`. Target: rescuing a survivor should feel like a real cost.
2. **Make nights readable.** A wave counter, direction-of-approach warning, and
   a "hold until dawn" bar. Right now you cannot tell how close you are to
   surviving the night.
3. **More creator content.** Cheapest win in the whole project: each new hair
   style, marking or extra is a list entry plus a few boxes in `avatar.ts`, and
   no gameplay is at risk. Saving favourite characters comes with it. Another
   body (bunny, wolf, robot) is roughly one `build*` function plus a species
   entry.
4. **Grid A\* pathfinding.** Required before the city map is worth building.
5. **Animation pass.** Attack swing, a stagger when hit, an idle sway. The rig
   is already there — `Avatar` exposes the limb pivots.
6. **Second location (city).** Reuses the generator with different constants;
   the real work is (4) and denser building layouts.
7. **Second mode (mammal).** The cheapest of the two remaining modes: same
   systems, no apocalypse, food loop only. It tests whether the mode data model
   actually holds.
8. **Save/load.** A run is currently lost on refresh.

## Deliberately deferred

**Mermaid.** The model and the traversal flag are both easy now; the problem is
the village has almost no water, so a mermaid would spend the whole run stranded.
She needs a map built around water first — that is a location job, not a
character job.

**Threats that react to flyers.** Right now a hovering fairy is hit by ground
melee exactly like anyone else. It works, but if flying becomes the obvious pick
in playtests, the answer is a threat that can reach up, not nerfing the wings.
