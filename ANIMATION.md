# Animation — how characters move

`README.md` is for players, `DESIGN.md` is why the game is shaped this way, and
`AGENTS.md` is how to work on it without breaking things. This file is the one
subject those three all defer to: how a character is built, how it is posed, why
it is done this way rather than the obvious alternative, and what is meant to
happen next.

Everything here lives in `src/render/avatar.ts`, `src/render/threatModel.ts` and
`src/poses.ts`.

## The decision

**Characters are procedurally built and procedurally posed. Nothing is
imported.** The rig is generated in code, the bodies are generated in code, and
the poses are numbers written in code. There are no `.glb` files, no clip
library, and no motion capture.

This is not inertia. It follows from three properties of this game that are not
going to change:

**Bodies are parameterised at runtime.** `Appearance` varies skin, hair style,
pattern, wings, accessory, height and build, and the creator has to show the
result live. An imported mesh is a fixed artifact; you would need one per
combination, which is combinatorial, or you lose the creator.

**`buildAvatar` must stay the single source of truth.** The creator preview and
the in-world model call it with the same data — that is the whole reason the
preview cannot lie. An imported asset forks that guarantee unless the creator
loads the same asset, at which point it can no longer show parameter changes.

**Three of the four bodies are not humanoid.** A cat with a diagonal gait and a
tail, a hovering fairy with wings, and a dragon. Every motion library and every
text-to-motion model in existence generates *humanoid* motion. A pipeline built
around them would serve the human and the zombie and nothing else — and the
hand-authoring system would still have to exist for the other three, sitting
next to a second, redundant path.

There is also an aesthetic reason. Captured motion assumes human proportions with
a spine, clavicles and finger chains. Retargeted onto a 1.7-unit character made
of boxes it reads as mush; chunky stylised characters want exaggerated,
low-key-count poses that stay legible from a fixed camera.

## The alternative that was investigated, and why it was not taken

Recorded so it does not get re-litigated from scratch. As of mid-2026 the
tooling is real and mature: `blender-mcp` drives Blender's Python API from an
LLM and ships as an official Claude connector; Tencent's open-weights HY-Motion
1.0 turns a text prompt into an SMPL-H skeleton clip and exports FBX/BVH; Mixamo
is still free and royalty-free though unmaintained. three 0.185 already has
`BVHLoader`, `FBXLoader` and `SkeletonUtils` sitting in `node_modules`.

None of that is blocked by anything. It is simply the wrong shape for this game,
for the reasons above, and it would add binary assets, load-time fetches and a
licensing surface the project currently has none of. A Blender-in-the-loop
workflow also cannot live inside `npm run check`, which is GPU-free and hermetic.

**If this is ever revisited, the only thing worth importing is motion, never
meshes.** A clip is bone rotation curves — no topology, no textures, no art
style — so it can retarget onto a code-built skeleton and leave the procedural
bodies intact. That path would be: name the humanoid bones to a standard
convention, import offline, retarget with an *explicit* `boneNameMap` (the
automatic mapping is known to produce inverted feet with `mixamorig`), and bake
to plain keyframe numbers at build time so nothing binary ships. Use generated
motion as reference footage to transcribe timings from, rather than as data.

The cheap half of that is the bone naming, and it costs nothing to decide early.

## How a character is built

**Parts are authored in the local space of the bone that carries them.** A
`Part` is geometry plus a colour plus a bone index. `Rig` in `avatar.ts`
collects them, then bakes each one into the skeleton's rest pose and merges them
with their colours in the vertices.

**Weights are rigid: every vertex is 1.0 on exactly one bone.** That is the
whole trick. Rigid skinning is mathematically identical to parenting the part to
that bone, which is why the conversion from nested `Group`s was verifiable as a
no-op rather than merely plausible. It also means adding a body part is adding a
`Part`, never adding a `Mesh` to a group.

The skeleton is deliberately small — `body`, `legL/R`, `armL/R`, `wingL/R` — and
maps one-to-one onto the groups that came before it. Bone order in `BONE_NAMES`
*is* the skeleton's index order.

**Bones are `Object3D`s.** `animateAvatar` therefore needed no changes when this
landed, and anything that wants to hang an object off a limb still can.

**What stays out of the merge**, and only these: translucent wings (one mesh per
side, see the gotchas), unlit effect meshes, and held items — a weapon has to be
hideable, which baked vertices are not, and the zombie hides its stick. A held
weapon hangs from the `weapon` grip bone, so its angle is independent of the
forearm instead of being an impossible rigid continuation of it.

A character is 2–4 draw calls — the extra one is the held item, which cannot be
baked in because it has to be hideable. Before this it was around twenty; the
night-combat frame went from 362 draw calls to 142. `shots` prints the number,
which is the regression test, so update it here when it moves.

The skeleton is one superset shared by every body: `body` (hips), `spine`,
`chest`, `neck`, `head`, `armL/R` → `foreL/R` (elbow), `legL/R` → `shinL/R`
(knee), `weapon` (right-hand grip), `wingL/R`, and `tail1..3`. A body that has no use for a bone hangs no
vertices off it, which costs a slot and buys clips that can be written once and
applied to anything.

Two conventions make that workable, and both are worth preserving:

**Pivots are given in `body` space, not parent-local.** The shoulder is at 1.2,
full stop. Inserting a joint between two others therefore moves nothing and
requires no number to be re-derived; `Rig.build` converts to parent-local
offsets at the end.

**Parts keep the frame they were authored in.** `rig.add(bone, part)` treats the
part as bone-local, which suits limbs; `rig.addIn('body', bone, part)` treats it
as body-space but skins it to `bone`, which is how the head cluster moved onto
the `head` bone without a single coordinate changing. Skinning only needs a
vertex to sit in rest space — which bone carries it from there is independent.

## How a character is posed

`animateAvatar(avatar, animation)` takes an `AvatarAnimation` — a pure
pose-parameter struct: `walkPhase`, `moveWeight`, `motionTime`, `idleTime`,
`attackProgress`, `searchProgress`, `workProgress`, `hurtAmount`,
`deathProgress`. Threats use the same struct; there is no separate anticipation
channel.

**Nothing inside reads a clock.** Keep it that way. It is what makes the pose
sheets deterministic and comparable between runs, and the moment a pose depends
on wall time they start flickering and stop being evidence.

### Clips

Animation is data, in `src/render/clips.ts`. A clip is a list of keys; a key is
a time and a set of per-bone euler offsets **added to the rest pose**, plus an
optional whole-body `move`. Everything being additive is what lets layers stack.

Each frame `animateAvatar` blends a locomotion base — idle cross-faded with walk
by `moveWeight` — and then adds one-shot overlays on top, each enveloped so it
fades in and out rather than popping. A flinch during a hammer swing now bends
the result of the swing instead of deleting it, which is exactly what the old
branch-per-action version got wrong.

Layers combine two ways, and picking the wrong one is the easiest mistake to
make here. Locomotion and small reactions are **added** — a flinch should bend
whatever pose is underneath, not delete it. Anything that commits the body to an
action — a swing, a crouch, a collapse — **overrides** the channels it touches,
because adding it on top of the carry pose it is meant to be leaving would land
it nowhere near where it was authored. Override clips are therefore absolute:
their numbers can be read as the pose itself.

Sign conventions, which you need before authoring anything. Models face +Z and
limbs hang along -Y:

- a thigh or upper arm rotated **negative** on X swings **forward**
- a shin rotated **positive** on X bends the knee — the only way a knee bends
- a forearm rotated **negative** on X closes the elbow
- `spine.y` twists the torso, `spine.x` leans it forward
- **`armR.z` positive swings the right arm out from the body; negative tucks it
  across the chest**, and the left arm is mirrored. Getting this backwards is
  what once carried the human's weapon through their own face.

### The armed human

Worth calling out because it drove the shape of everything above. The weapon is
a rigid box hanging off the forearm along -Y, so with the arm relaxed it points
at the floor and the character reads as an old man with a cane. `HUMAN_CARRY`
folds the elbow hard and pushes it out from the ribs, which turns the same box
into a bat held at the ready — and it has to appear in *every* human clip that
is not itself a swing, or the weapon drops between them.

The attack is a baseball swing, and the power comes from the torso rather than
the arm: `spine.y` travels nearly two radians from coil to follow-through and
the arms ride it. That is the difference between a swing and a wave.

Adding an animation should be adding a clip and nothing else. Clips are selected
by `Avatar.clipSet`, which is usually the species — the exception is the zombie,
which is built on the human body but must not inherit its clips, since it has no
weapon to swing and shambles rather than walks.

### Attack timing

`attackProgress` runs 0..1 across the **whole** swing with contact at `IMPACT_T`
(0.34). Everything before that is anticipation the player can read; everything
after is follow-through.

This required a simulation change, because the old code dealt damage on the
frame the swing started, which made a windup structurally impossible. Now
`player.attackWindup` and `jobs.guardAttackWindup` defer the hit — the swing
begins, the telegraph runs, and `resolveSwing` lands the damage. Targets are
chosen at contact rather than on the press, so a swing can miss something that
walked out of range. Threats already worked this way.

Two things to keep in mind if you touch it:

- The renderer stretches the clip so its impact key falls on the frame damage
  lands: a swing runs for `windup / IMPACT_T` seconds. Change `IMPACT_T` and the
  timing stays correct automatically.
- Guard damage is accumulated per landed swing rather than per started one, so
  damage per second is identical under fast-forward, where one update can start
  several swings. `ai-smoke` asserts this.

## Verifying

Open **Animation debug** from the main menu to judge motion. It continuously
runs the current shared avatar and threat builders, so it is the authoritative
view for timing, transitions and held-item attachment.

`npm run poses` captures those same builders at fixed phases into
`.shots/poses/`, one PNG per sheet. **A pre-existing PNG is never evidence:
rerun `npm run poses` before reading it.** The run writes `manifest.json` and
stamps each sheet with a fingerprint of the pose sources so stale captures are
recognizable. Neither `smoke` nor `shots` nor the typechecker can tell you that
an attack has no windup; the live wall and a freshly generated sheet can.

## Where this is going

Staged deliberately so each step is verifiable on its own. **Stages 1 to 4 are
done; 5 is planned, not built.**

1. ~~**Contact-sheet harness.**~~ Done. `npm run poses`.
2. ~~**Rigid-skin refactor.**~~ Done. Zero visual change, 362 → 142 draw calls.
3. ~~**Bone density and a clip system.**~~ Done. Elbows, knees, spine, neck, head
   and tails; poses moved out of `animateAvatar` into `clips.ts`.
4. ~~**Blending and attack timing.**~~ Done. Additive enveloped layers, and a
   real windup with the damage frame pinned to the clip's impact key.
5. **Geometry quality.** Tapered limbs, a jointed torso, denser heads, and hands
   and feet that are more than boxes. Cheap now that a character is a handful of
   draw calls, and it was pointless before the rig could move well.

Beyond that, in rough order of value: **secondary motion** (hair, scarves and
the skirt currently move rigidly with the bone that carries them); **a look-at
layer**, now that `head` and `neck` are real bones, so characters track what
they are fighting; and **foot planting**, so a stride does not skate when the
walk phase and the actual ground speed disagree.

### Known limitations

- **Two segments per limb, no more.** There is an elbow and a knee, but no
  wrist, ankle or shoulder. Hands and feet rotate rigidly with the segment above
  them, which reads as a boot and a mitten — fine at this fidelity, and the
  thing stage 5 would address first.
- **Deaths are one shared clip.** `die` collapses forward and holds; it is not
  species-specific, and the cat and dragon in particular deserve their own.
- **Euler blending.** Poses are interpolated as euler triples rather than
  quaternions. That is correct enough for the small offsets used here, but a
  clip that swings a bone through more than about 90° in one interval can take
  the ugly path. Add an intermediate key rather than reaching for quaternions.

  This has already bitten once, so it is not hypothetical. The human attack's
  take-back → load interval rotated the weapon bone 176° on one channel, and the
  independent per-channel lerp swept the bat straight through the character's
  head around t≈0.13 — invisible to the seven-column pose sheet, which steps
  right over it. The fix is the three keys now in `ATTACK_HUMAN`: quaternion
  slerp samples of the two surrounding keys at u = 0.25, 0.5, 0.75, placed at
  the `t` the original ease put each u at, with the interval switched to linear
  so the key spacing carries the easing instead of doubling it. If you author a
  big rotation, sample the arc rather than trusting two keys.

## Gotchas specific to this rig

- **Whitening `material.color` does nothing to a vertex-coloured mesh.** It
  multiplies against the vertex colours, so it is the identity. The hit flash is
  a `uTint` uniform injected into the material, driven by `Avatar.setTint`. The
  parasite and robot still use per-part materials and the older `tintable` path,
  so both survive; `threats-hurt` in the pose sheets covers them together.
- **A skinned mesh's bounding sphere is measured in the bind pose** and nothing
  recomputes it when a bone moves, so a wide swing at the edge of the screen can
  cull a character that is still visible. `inflateBounds` pads the radius.
- **Merging translucent parts fixes their blend order.** The renderer sorts
  separate objects back-to-front as the camera orbits; a merged mesh is stuck
  with whatever order its vertex buffer has. Wings are kept one mesh per side for
  this reason. It is also why the skinning rebuild is a hair off pixel-exact on
  the flying bodies — measured at one mesh per part it does not reach zero
  either, so the merge was kept and the residue bounded instead.
- **Bake before scaling, and let three own the bind matrix.** Parts are baked
  with the root untransformed and `root.scale` is applied afterwards, so a swing
  still deforms in unscaled space exactly as it did when the scale sat above a
  group. This works because `bindMatrixInverse` is recomputed every frame in
  attached bind mode; do not switch bind modes without re-deriving that.
- **Wings do not cast shadows in-world.** They never did. The creator preview
  turns casting on for everything it is handed, which is why it looks different
  there.
