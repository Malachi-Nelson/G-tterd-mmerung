// Every rule number in one place. The browser and the server both read this file,
// so one edit changes practice and online play alike.

export const CONFIG = {
  tickHours: 8,
  startTreasury: 10,
  occupiedIndustry: 0.5, // share of Industry you get from land that was not yours at the start

  // cost in Industry, attack and defence strength per unit
  units: {
    inf: { name: 'Infantry', cost: 3, atk: 2, def: 3 },
    arm: { name: 'Armor', cost: 7, atk: 6, def: 4 },
    art: { name: 'Artillery', cost: 5, atk: 3, def: 1 },
  },

  fortCost: 4,
  fortMax: 3,
  fortBonus: 0.2, // defence bonus per fort level
  aaCost: 4,
  aaMax: 2,
  buildMinIndustry: 3, // units can be raised in a supplied territory with at least this much Industry

  // Multipliers by terrain. armAtk applies to attacking armor, infDef to defending infantry,
  // def to every defender.
  terrain: {
    plain: { armAtk: 1.2, infDef: 1.0, def: 1.0 },
    desert: { armAtk: 1.1, infDef: 1.0, def: 1.0 },
    forest: { armAtk: 0.8, infDef: 1.2, def: 1.0 },
    city: { armAtk: 0.7, infDef: 1.3, def: 1.0 },
    mountain: { armAtk: 0.7, infDef: 1.0, def: 1.3 },
  },

  capitalDefence: 1.5, // a nation defending its own capital fights this much harder
  seaAttack: 0.5, // strength of an attack across a sea lane
  unsupplied: 0.5, // strength of a force that is cut off from its capital
  airBonus: 0.3, // an air strike adds this share to your side of one battle
  aaPerLevel: 0.1, // each AA level in the target takes this much off an attacker's air bonus
  airMin: 0.1,

  // Combat is pure numbers. The stronger side wins; a tie goes to the defender.
  loserLoss: 0.5, // share of units the loser loses
  winnerLossFactor: 0.5, // winner loses this x (loser strength / winner strength)
  overrun: 3, // at this strength ratio the loser is destroyed and cannot retreat

  // Nation traits: historical flavour on an even power budget.
  traits: {
    GER: { armAtk: 1.35, text: 'Panzer doctrine: armor attacks 35% harder.' },
    SOV: {
      unitCost: { inf: 2 },
      // Industry multiplier grows through the war: weak first week, strongest late.
      ramp: { start: 0.45, step: 0.1, everyTicks: 21, max: 0.75 },
      text: 'Mass mobilisation: infantry costs 2. Industry starts at 45% and grows 10% every week up to 75%.',
    },
    UK: { airStrikes: 2, text: 'Royal Air Force: two air strikes per tick. Home islands can only be reached by sea.' },
    FRA: { infDef: 1.3, armAtk: 0.85, text: 'Fortress army: infantry defends 30% better, armor attacks 15% worse. Starts fortified.' },
    ITA: { seaAttack: 0.75, atk: 0.8, text: 'Regia Marina: attacks across sea lanes lose only 25% (others lose 50%). Ill-equipped army: all attacks are 20% weaker.' },
  },
  defaultAirStrikes: 1,

  // AI. threshold = how much stronger than the defender it wants to be before attacking.
  doctrines: {
    aggressive: { threshold: 1.15, armorShare: 0.5, fortify: false, text: 'Attacks whenever it has an edge.' },
    opportunist: { threshold: 1.45, armorShare: 0.35, fortify: true, text: 'Attacks only weak neighbours.' },
    defensive: { threshold: 2.2, armorShare: 0.15, fortify: true, text: 'Digs in and rarely attacks.' },
  },

  maxOrders: 60,
  historyLimit: 400, // ticks of map history kept for the replay
};

export const UNIT_TYPES = ['inf', 'arm', 'art'];
