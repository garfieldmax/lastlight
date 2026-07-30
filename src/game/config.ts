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
    /** Food produced per forager per minute. Never enough on its own. */
    forageFoodPerMin: 0.9,
    /** Wall HP repaired per builder per second. */
    repairHpPerSec: 1.6,
    /** Damage per guard per second against threats inside the base radius. */
    guardDps: 7,
    /** Visual attack cadence for individual guards; damage remains aggregate DPS. */
    guardAttackCooldown: 0.9,
    /** Visual work cadence while a damaged wall is actively being repaired. */
    builderWorkCooldown: 1.1,
  },

  threats: {
    /** Threats in the first night wave. */
    baseWave: 5,
    /** Extra threats added per night survived. */
    wavePerNight: 4,
    /** Trickle spawns during daylight, per minute. */
    dayTricklePerMin: 2,
    attackCooldown: 1.0,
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
