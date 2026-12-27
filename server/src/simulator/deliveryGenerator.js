import { ExtrasType, WicketType } from '../generated/prisma/enums.ts';

const SQUADS = {
  India: {
    batters: [
      'R. Sharma', 'V. Kohli', 'S. Gill', 'S. Yadav', 'H. Pandya',
      'R. Jadeja', 'R. Pant', 'A. Patel', 'J. Bumrah', 'M. Siraj', 'K. Yadav',
    ],
    bowlers: ['J. Bumrah', 'M. Siraj', 'H. Pandya', 'K. Yadav', 'A. Patel'],
  },
  Australia: {
    batters: [
      'T. Head', 'M. Marsh', 'S. Smith', 'G. Maxwell', 'M. Stoinis',
      'J. Inglis', 'P. Cummins', 'M. Starc', 'A. Zampa', 'J. Hazlewood', 'N. Ellis',
    ],
    bowlers: ['M. Starc', 'P. Cummins', 'J. Hazlewood', 'A. Zampa', 'M. Stoinis'],
  },
  England: {
    batters: [
      'J. Buttler', 'P. Salt', 'H. Brook', 'L. Livingstone', 'J. Bairstow',
      'S. Curran', 'M. Ali', 'C. Woakes', 'A. Rashid', 'M. Wood', 'J. Archer',
    ],
    bowlers: ['J. Archer', 'M. Wood', 'S. Curran', 'A. Rashid', 'C. Woakes'],
  },
  'South Africa': {
    batters: [
      'Q. de Kock', 'A. Markram', 'H. Klaasen', 'D. Miller', 'T. Stubbs',
      'M. Jansen', 'K. Maharaj', 'K. Rabada', 'A. Nortje', 'T. Shamsi', 'L. Ngidi',
    ],
    bowlers: ['K. Rabada', 'A. Nortje', 'M. Jansen', 'K. Maharaj', 'T. Shamsi'],
  },
  'New Zealand': {
    batters: [
      'D. Conway', 'F. Allen', 'K. Williamson', 'D. Mitchell', 'G. Phillips',
      'M. Chapman', 'M. Santner', 'T. Boult', 'T. Southee', 'L. Ferguson', 'I. Sodhi',
    ],
    bowlers: ['T. Boult', 'L. Ferguson', 'T. Southee', 'M. Santner', 'I. Sodhi'],
  },
};

const getSquad = (teamName, fallbackKey) => SQUADS[teamName] || SQUADS[fallbackKey];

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

  const squadA = getSquad(scoreboard.teamA, 'India');
  const squadB = getSquad(scoreboard.teamB, 'Australia');
  const batters = innings === 1 ? squadA.batters : squadB.batters;
  const bowlers = innings === 1 ? squadB.bowlers : squadA.bowlers;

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
