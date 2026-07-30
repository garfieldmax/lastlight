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

**Jobs are the only base management.** Foragers make food (never enough alone),
builders repair the wall (costs scrap), guards shoot anything at the perimeter.
Three jobs is enough to make the assignment a real choice; more would be noise
until the loop is proven.

## Known rough edges

- No pathfinding (above).
- Threats spawn at map edges and beeline; there is no sense of a front.
- Nothing to spend medicine on except healing yourself.
- No sound, no sprites, no animation — everything is a coloured shape.
- Survivors have no personality: no names on screen, no traits, no morale.
- The 10-minute prep is real time; most playtests will want `T` at ×4.

## Next steps, in the order they are worth doing

1. **Balance the food clock.** Play three runs. Numbers to move first:
   `foodPerSurvivorPerMin`, `forageFoodPerMin`, container amounts,
   `lootRichness`. Target: rescuing a survivor should feel like a real cost.
2. **Make nights readable.** A wave counter, direction-of-approach warning, and
   a "hold until dawn" bar. Right now you cannot tell how close you are to
   surviving the night.
3. **Grid A\* pathfinding.** Required before the city map is worth building.
4. **Sprites + a tileset.** The shapes are fine for testing but stop being fine
   the moment anyone else looks at it.
5. **Second location (city).** Reuses the generator with different constants;
   the real work is (3) and denser building layouts.
6. **Second mode (mammal).** The cheapest of the two remaining modes: same
   systems, no apocalypse, food loop only. It tests whether the mode data model
   actually holds.
7. **Save/load.** A run is currently lost on refresh.

## Deliberately deferred

Magical mode. Mermaids need water traversal and fairies need to ignore terrain,
which means the movement system grows a traversal-mask concept. That is a real
change and should not happen until the survival loop is settled.
