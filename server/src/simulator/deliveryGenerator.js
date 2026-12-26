import { ExtrasType, WicketType } from '../generated/prisma/enums.ts';

const TEAM_A_BATTERS = [
  'R. Sharma',
  'V. Kohli',
  'S. Gill',
  'S. Yadav',
  'H. Pandya',
  'R. Jadeja',
  'R. Pant',
  'A. Patel',
  'J. Bumrah',
  'M. Siraj',
  'K. Yadav',
];

const TEAM_B_BATTERS = [
  'T. Head',
  'M. Marsh',
  'S. Smith',
  'G. Maxwell',
  'M. Stoinis',
  'J. Inglis',
  'P. Cummins',
  'M. Starc',
  'A. Zampa',
  'J. Hazlewood',
  'N. Ellis',
];

const TEAM_A_BOWLERS = ['J. Bumrah', 'M. Siraj', 'H. Pandya', 'K. Yadav', 'A. Patel'];
const TEAM_B_BOWLERS = ['M. Starc', 'P. Cummins', 'J. Hazlewood', 'A. Zampa', 'M. Stoinis'];

const WICKET_OUTCOMES = [
  WicketType.CAUGHT,
  WicketType.CAUGHT,
  WicketType.CAUGHT,
  WicketType.BOWLED,
  WicketType.BOWLED,
  WicketType.LBW,
  WicketType.RUN_OUT,
  WicketType.STUMPED,
];

/**
 * Weighted T20 delivery outcomes (sum = 100).
 * Accepts an injectable `rng` function returning [0, 1) for deterministic testing.
 */
const WEIGHTED_OUTCOMES = [
  { weight: 34, build: () => ({ runsBat: 0, extras: 0, extrasType: ExtrasType.NONE, isWicket: false }) },
  { weight: 30, build: () => ({ runsBat: 1, extras: 0, extrasType: ExtrasType.NONE, isWicket: false }) },
  { weight: 10, build: () => ({ runsBat: 2, extras: 0, extrasType: ExtrasType.NONE, isWicket: false }) },
  { weight: 2, build: () => ({ runsBat: 3, extras: 0, extrasType: ExtrasType.NONE, isWicket: false }) },
  { weight: 10, build: () => ({ runsBat: 4, extras: 0, extrasType: ExtrasType.NONE, isWicket: false }) },
  { weight: 4, build: () => ({ runsBat: 6, extras: 0, extrasType: ExtrasType.NONE, isWicket: false }) },
  { weight: 3, build: () => ({ runsBat: 0, extras: 1, extrasType: ExtrasType.WIDE, isWicket: false }) },
  { weight: 2, build: () => ({ runsBat: 0, extras: 1, extrasType: ExtrasType.NO_BALL, isWicket: false }) },
  { weight: 1, build: () => ({ runsBat: 0, extras: 1, extrasType: ExtrasType.BYE, isWicket: false }) },
  { weight: 1, build: () => ({ runsBat: 0, extras: 1, extrasType: ExtrasType.LEG_BYE, isWicket: false }) },
  {
    weight: 3,
    build: (rng) => ({
      runsBat: 0,
      extras: 0,
      extrasType: ExtrasType.NONE,
      isWicket: true,
      wicketType: WICKET_OUTCOMES[Math.floor(rng() * WICKET_OUTCOMES.length)],
    }),
  },
];

const TOTAL_WEIGHT = WEIGHTED_OUTCOMES.reduce((sum, entry) => sum + entry.weight, 0);

/**
 * Generates a realistic cricket delivery based on persisted scoreboard state.
 */
export const generateDelivery = (scoreboard, { rng = Math.random } = {}) => {
  const innings = scoreboard.currentInnings === 2 ? 2 : 1;
  const active = innings === 2 ? scoreboard.innings2 : scoreboard.innings1;

  const batters = innings === 1 ? TEAM_A_BATTERS : TEAM_B_BATTERS;
  const bowlers = innings === 1 ? TEAM_B_BOWLERS : TEAM_A_BOWLERS;

  const wicketsLost = Math.min(active.wickets, batters.length - 2);
  const strikeIndex = active.legalBalls % 2 === 0 ? wicketsLost : wicketsLost + 1;
  const batsman = batters[Math.min(strikeIndex, batters.length - 1)];

  const overIndex = Math.floor(active.legalBalls / 6);
  const bowler = bowlers[overIndex % bowlers.length];

  const roll = rng() * TOTAL_WEIGHT;
  let cumulative = 0;
  let chosen = WEIGHTED_OUTCOMES[0];
  for (const candidate of WEIGHTED_OUTCOMES) {
    cumulative += candidate.weight;
    if (roll < cumulative) {
      chosen = candidate;
      break;
    }
  }

  const outcome = chosen.build(rng);
  return {
    batsman,
    bowler,
    ...outcome,
    playerOut: outcome.isWicket ? batsman : null,
  };
};
