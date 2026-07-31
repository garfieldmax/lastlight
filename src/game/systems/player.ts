import type { Input } from '../../core/input';
import { dist } from '../../core/math';
import { CONFIG } from '../config';
import { resetNavigation } from '../navigation';
import { carriedTotal, carryCapacity, homeSurvivors, pushLog } from '../state';
import type { Container, GameState, JobId, ResourceId, Survivor } from '../types';
import { moveWithCollision } from '../world';

const PLAYER_RADIUS = 10;
const RESOURCE_LABEL: Record<ResourceId, string> = {
  food: 'food',
  scrap: 'scrap',
  meds: 'meds',
};

export function updatePlayer(state: GameState, input: Input, dt: number): void {
  const p = state.player;
  p.attackTimer = Math.max(0, p.attackTimer - dt);
  p.invulnTimer = Math.max(0, p.invulnTimer - dt);
  // Before input, so a swing started this frame lands on a later one.
  resolveSwing(state);

  const axis = input.axis();
  if (axis.x !== 0 || axis.y !== 0) {
    p.facing = axis;
    const speed = CONFIG.player.speed * p.species.speed;
    moveWithCollision(
      state.tiles,
      p.pos,
      axis.x * speed * dt,
      axis.y * speed * dt,
      PLAYER_RADIUS,
      p.species.flies === true,
    );
    // Moving cancels a search in progress.
    if (p.searchTargetId !== null) resetSearch(state);
  }

  if (input.wasPressed('Space')) attack(state);

  const inBase = dist(p.pos, state.base.pos) <= CONFIG.base.radiusTiles * CONFIG.tile;
  const container = nearestContainer(state);
  const survivor = nearestWaitingSurvivor(state);

  handleInteract(state, input, dt, { inBase, container, survivor });
  handleBaseCommands(state, input, inBase);
  updatePrompt(state, { inBase, container, survivor });
}

interface Context {
  inBase: boolean;
  container: Container | null;
  survivor: Survivor | null;
}

function handleInteract(state: GameState, input: Input, dt: number, ctx: Context): void {
  const p = state.player;
  const holdingE = input.isDown('KeyE');

  if (ctx.container && holdingE) {
    if (p.searchTargetId !== ctx.container.id) {
      p.searchTargetId = ctx.container.id;
      p.searchProgress = 0;
    }
    p.searchProgress += dt;
    if (p.searchProgress >= CONFIG.loot.searchSeconds) {
      collect(state, ctx.container);
      resetSearch(state);
    }
    return;
  }

  if (p.searchTargetId !== null) resetSearch(state);

  if (!input.wasPressed('KeyE')) return;

  if (ctx.survivor) {
    ctx.survivor.status = 'following';
    ctx.survivor.activity = 'following';
    ctx.survivor.workSite = null;
    resetNavigation(ctx.survivor.navigation);
    pushLog(state, `${ctx.survivor.name} is following you.`, 'good');
    return;
  }

  if (ctx.inBase) deposit(state);
}

function handleBaseCommands(state: GameState, input: Input, inBase: boolean): void {
  if (!inBase) return;

  if (input.wasPressed('KeyR')) reinforce(state);
  if (input.wasPressed('KeyH')) heal(state);
  if (input.wasPressed('Digit1')) assignJob(state, 'forager');
  if (input.wasPressed('Digit2')) assignJob(state, 'builder');
  if (input.wasPressed('Digit3')) assignJob(state, 'guard');
}

function updatePrompt(state: GameState, ctx: Context): void {
  const p = state.player;
  if (ctx.container) {
    const pct = Math.floor((p.searchProgress / CONFIG.loot.searchSeconds) * 100);
    state.prompt =
      p.searchTargetId === ctx.container.id
        ? `Searching… ${pct}%`
        : `[E] Search — ${ctx.container.amount} ${RESOURCE_LABEL[ctx.container.kind]}`;
    return;
  }
  if (ctx.survivor) {
    state.prompt = `[E] Rescue ${ctx.survivor.name}`;
    return;
  }
  if (ctx.inBase) {
    state.prompt =
      carriedTotal(state) > 0
        ? '[E] Unload  ·  [R] Reinforce  ·  [1/2/3] Jobs'
        : '[R] Reinforce  ·  [H] Use meds  ·  [1/2/3] Jobs';
    return;
  }
  state.prompt = null;
}

function resetSearch(state: GameState): void {
  state.player.searchTargetId = null;
  state.player.searchProgress = 0;
}

function nearestContainer(state: GameState): Container | null {
  let best: Container | null = null;
  let bestD = CONFIG.player.interactRange;
  for (const c of state.containers) {
    if (c.searched) continue;
    const d = dist(c.pos, state.player.pos);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

function nearestWaitingSurvivor(state: GameState): Survivor | null {
  let best: Survivor | null = null;
  let bestD = CONFIG.player.interactRange;
  for (const s of state.survivors) {
    if (s.status !== 'waiting') continue;
    const d = dist(s.pos, state.player.pos);
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

function collect(state: GameState, container: Container): void {
  const free = carryCapacity(state) - carriedTotal(state);
  if (free <= 0) {
    pushLog(state, 'Your pack is full.', 'bad');
    return;
  }
  const taken = Math.min(free, container.amount);
  state.player.carrying[container.kind] += taken;
  container.amount -= taken;
  if (container.amount <= 0) container.searched = true;
  pushLog(state, `+${taken} ${RESOURCE_LABEL[container.kind]}`, 'good');
  if (container.amount > 0) pushLog(state, 'No room for the rest.', 'bad');
}

function deposit(state: GameState): void {
  const c = state.player.carrying;
  const total = carriedTotal(state);
  if (total <= 0) return;
  state.store.food += c.food;
  state.store.scrap += c.scrap;
  state.store.meds += c.meds;
  pushLog(state, `Stored ${c.food} food, ${c.scrap} scrap, ${c.meds} meds.`, 'good');
  c.food = 0;
  c.scrap = 0;
  c.meds = 0;
}

function reinforce(state: GameState): void {
  const base = state.base;
  if (base.wallLevel >= CONFIG.base.maxWallLevel) {
    pushLog(state, 'The walls cannot be built any higher.', 'info');
    return;
  }
  const cost = CONFIG.base.reinforceCost(base.wallLevel);
  if (state.store.scrap < cost) {
    pushLog(state, `Need ${cost} scrap to reinforce (have ${Math.floor(state.store.scrap)}).`, 'bad');
    return;
  }
  state.store.scrap -= cost;
  base.wallLevel += 1;
  base.wallMaxHp = CONFIG.base.wallHpPerLevel * base.wallLevel;
  base.wallHp = base.wallMaxHp;
  pushLog(state, `Walls reinforced to level ${base.wallLevel}.`, 'good');
}

function heal(state: GameState): void {
  const p = state.player;
  if (state.store.meds < 1) {
    pushLog(state, 'No medicine left.', 'bad');
    return;
  }
  if (p.hp >= p.maxHp) return;
  state.store.meds -= 1;
  p.hp = Math.min(p.maxHp, p.hp + 40);
  pushLog(state, 'Patched up.', 'good');
}

function assignJob(state: GameState, job: JobId): void {
  const home = homeSurvivors(state);
  if (home.length === 0) {
    pushLog(state, 'Nobody is home to reassign.', 'bad');
    return;
  }
  const candidates = home.filter((s) => s.job !== job);
  if (candidates.length === 0) return;
  // Pull from whichever job currently has the most people.
  const counts = new Map<JobId, number>();
  for (const s of home) counts.set(s.job, (counts.get(s.job) ?? 0) + 1);
  candidates.sort((a, b) => (counts.get(b.job) ?? 0) - (counts.get(a.job) ?? 0));
  const picked = candidates[0]!;
  picked.job = job;
  picked.activity = picked.carriedFood > 0 ? 'returning' : 'idle';
  picked.activityTimer = 0;
  picked.workSite = null;
  picked.targetThreatId = null;
  resetNavigation(picked.navigation);
  pushLog(state, `${picked.name} is now a ${job}.`, 'info');
}

export function damagePlayer(state: GameState, amount: number): void {
  const p = state.player;
  if (p.invulnTimer > 0) return;
  p.hp -= amount;
  p.invulnTimer = CONFIG.player.hurtInvuln;
  if (p.hp <= 0) {
    p.hp = 0;
    state.phase = 'over';
    state.gameOverReason = 'You died out there.';
  }
}

/**
 * Starts a swing. The hit does not land here — it lands `attackWindup` seconds
 * later, in `resolveSwing`, so the animation has room to telegraph it. Targets
 * are picked at contact rather than on the press, which means a swing can miss
 * something that walked away from it.
 */
function attack(state: GameState): void {
  const p = state.player;
  if (p.attackTimer > 0) return;
  p.attackTimer = CONFIG.player.attackCooldown;
  p.attackPending = true;
}

/** Called every tick: lands the pending hit once the wind-up has elapsed. */
export function resolveSwing(state: GameState): void {
  const p = state.player;
  if (!p.attackPending) return;
  const elapsed = CONFIG.player.attackCooldown - p.attackTimer;
  if (elapsed < CONFIG.player.attackWindup) return;
  p.attackPending = false;

  const damage = CONFIG.player.attackDamage * p.species.might;
  let hit = false;
  for (const t of state.threats) {
    if (dist(t.pos, p.pos) > CONFIG.player.attackRange) continue;
    // Only what is roughly in front of us.
    const dx = t.pos.x - p.pos.x;
    const dy = t.pos.y - p.pos.y;
    const len = Math.hypot(dx, dy) || 1;
    if ((dx / len) * p.facing.x + (dy / len) * p.facing.y < 0.1) continue;
    t.hp -= damage;
    t.hurtTimer = CONFIG.animation.hitStaggerSeconds;
    hit = true;
  }
  if (hit) state.threats = state.threats.filter((t) => t.hp > 0);
}
