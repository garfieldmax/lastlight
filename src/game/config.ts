/** Every tunable number lives here so balance passes are one file. */
export const CONFIG = {
  tile: 32,
  mapW: 70,
  mapH: 70,

  /** Seconds of quiet before the apocalypse begins. */
  prepSeconds: 600,
  /** Length of one full day+night after the apocalypse, in seconds. */
  dayLength: 150,
  /** Fraction of the cycle that is night. */
  nightFraction: 0.4,

  player: {
    speed: 150,
    maxHp: 100,
    baseCarry: 40,
    attackDamage: 14,
    attackRange: 42,
    attackCooldown: 0.45,
    /** Telegraph before the hit lands, so the swing can be read. */
    attackWindup: 0.12,
    interactRange: 46,
    hurtInvuln: 0.6,
  },

  base: {
    /** Tiles from the base centre that count as "inside". */
    radiusTiles: 4.5,
    startFood: 60,
    startScrap: 0,
    startMeds: 0,
    /** Food eaten per survivor per minute. */
    foodPerSurvivorPerMin: 1.4,
    /** Food the player themself eats per minute. */
    foodPlayerPerMin: 1.0,
    wallHpPerLevel: 120,
    /** Scrap cost to go from level n to n+1. */
    reinforceCost: (level: number) => 25 + level * 20,
    repairScrapPerHp: 0.25,
    maxWallLevel: 6,
  },

  jobs: {
    /** Target average food production per forager per minute. */
    forageFoodPerMin: 0.9,
    /** Work portion of a forage trip; travel makes the full cycle longer. */
    forageWorkSeconds: 30,
    /** A visible trip pays in a batch rather than continuously at the base. */
    forageFoodPerTrip: 0.6,
    /** Forage sites sit beyond the safe yard but remain in the nearby village. */
    forageMinTiles: 7,
    forageMaxTiles: 12,
    survivorWorkSpeed: 90,
    /** Exposed workers abandon their task when a threat comes this close. */
    dangerRangeTiles: 5,
    /** Wall HP repaired per builder per second. */
    repairHpPerSec: 1.6,
    /** Damage per second dealt by each guard to one selected threat. */
    guardDps: 7,
    /** Individual guard attack cadence. */
    guardAttackCooldown: 0.9,
    /** Telegraph before a guard's hit lands. */
    guardAttackWindup: 0.22,
    /** Target-claim penalty spreads several guards across a wave. */
    guardClaimPenalty: 96,
    /** Guards move between coarse perimeter sectors instead of chasing every pixel. */
    guardResponseSectors: 12,
    guardRepositionDistance: 20,
    /** Visual work cadence while a damaged wall is actively being repaired. */
    builderWorkCooldown: 1.1,
    /** Visual gather cadence while a forager is working. */
    forageWorkCooldown: 1.4,
  },

  combat: {
    /** Prevent pathological fast-forward frames from emitting unbounded attacks. */
    maxAttackEventsPerUpdate: 8,
  },

  navigation: {
    /** AI collision is sampled in short moves so ×16 cannot tunnel through a tile. */
    maxMoveStep: 8,
    waypointRadius: 3,
    repathSeconds: 0.35,
    stuckSeconds: 0.5,
    survivorRadius: 8,
    threatRadius: 9,
    followDistance: 34,
    followSpeed: 145,
  },

  threats: {
    /** Threats in the first night wave. */
    baseWave: 8,
    /** Extra threats added per night survived. */
    wavePerNight: 5,
    /** Trickle spawns during daylight, per minute. */
    dayTricklePerMin: 3,
    attackCooldown: 1.0,
    /** Hunters accelerate on their final approach to exposed prey. */
    hunterPursuitMultiplier: 1.25,
    /** Swarm attackers claim different close-in positions around one target. */
    swarmSpacing: 18,
    /** Extra pixels beyond the perimeter that guards can shoot into. */
    guardReach: 50,
  },

  loot: {
    /** Seconds of holding E to empty one container. */
    searchSeconds: 1.6,
  },

  animation: {
    /** Radians of walk cycle per pixel for a baseline human. */
    walkPhasePerPixel: 0.1,
    /** How quickly movement blends in and out, per wall-clock second. */
    moveBlendPerSec: 10,
    /** Maximum visible yaw change, so threats turn instead of snapping sideways. */
    threatTurnRadiansPerSec: 8,
    /** Fast-forward cap for readable one-shot animation playback. */
    maxVisualTimeScale: 4,
    hitStaggerSeconds: 0.15,
    threatDeathSeconds: 0.5,
  },

  /**
   * The skip-prep button in the HUD. Enough of a base to look at without
   * playing the ten-minute scavenge first: stock, staff and nightfall.
   */
  debug: {
    grant: { food: 120, scrap: 90, meds: 15 },
    /** Survivors pulled in per press, one per job. */
    survivors: 3,
  },
};

export const NIGHT_START = 1 - CONFIG.nightFraction;
