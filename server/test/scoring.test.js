import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ExtrasType, MatchStatus, WicketType } from '../src/generated/prisma/enums.ts';
import {
  calculateInningsSummary,
  calculateMatchScoreboard,
  calculateRunRate,
  computeNextDeliveryPosition,
  formatOvers,
  isLegalDelivery,
  normalizeBallInput,
} from '../src/services/scoring.service.js';

describe('Cricket Scoring Engine', () => {
  it('distinguishes legal vs illegal deliveries accurately', () => {
    assert.equal(isLegalDelivery(ExtrasType.NONE), true);
    assert.equal(isLegalDelivery(ExtrasType.BYE), true);
    assert.equal(isLegalDelivery(ExtrasType.LEG_BYE), true);
    assert.equal(isLegalDelivery(ExtrasType.WIDE), false);
    assert.equal(isLegalDelivery(ExtrasType.NO_BALL), false);
    assert.equal(isLegalDelivery(ExtrasType.PENALTY), false);
  });

  it('formats overs using cricket notation (X.Y, base-6 balls)', () => {
    assert.equal(formatOvers(0), '0.0');
    assert.equal(formatOvers(1), '0.1');
    assert.equal(formatOvers(5), '0.5');
    assert.equal(formatOvers(6), '1.0');
    assert.equal(formatOvers(26), '4.2');
    assert.equal(formatOvers(120), '20.0');
  });

  it('computes run rate using total runs divided by true legal overs (legalBalls / 6)', () => {
    assert.equal(calculateRunRate(0, 0), 0);
    assert.equal(calculateRunRate(10, 0), 0);
    assert.equal(calculateRunRate(12, 6), 12);
    // 39 runs in 4.2 overs (26 legal balls) => 39 / (26 / 6) = 9.00 (NOT 39 / 4.2 = 9.29)
    assert.equal(calculateRunRate(39, 26), 9);
    assert.equal(calculateRunRate(10, 12), 5);
  });

  it('computes next over and ball slot from legal balls count', () => {
    assert.deepEqual(computeNextDeliveryPosition(0), { over: 1, ball: 1 });
    assert.deepEqual(computeNextDeliveryPosition(5), { over: 1, ball: 6 });
    assert.deepEqual(computeNextDeliveryPosition(6), { over: 2, ball: 1 });
    assert.deepEqual(computeNextDeliveryPosition(26), { over: 5, ball: 3 });
  });

  it('normalizes dot ball, four, six, wide, no-ball, bye, leg bye, and wicket', () => {
    const dot = normalizeBallInput({ batsman: 'A', bowler: 'B', runsBat: 0 });
    assert.equal(dot.totalRuns, 0);
    assert.equal(dot.isLegal, true);

    const four = normalizeBallInput({ batsman: 'A', bowler: 'B', runsBat: 4 });
    assert.equal(four.totalRuns, 4);
    assert.equal(four.isLegal, true);

    const six = normalizeBallInput({ batsman: 'A', bowler: 'B', runsBat: 6 });
    assert.equal(six.totalRuns, 6);
    assert.equal(six.isLegal, true);

    const wide = normalizeBallInput({ batsman: 'A', bowler: 'B', extras: 1, extrasType: ExtrasType.WIDE });
    assert.equal(wide.totalRuns, 1);
    assert.equal(wide.isLegal, false);

    const noBall = normalizeBallInput({ batsman: 'A', bowler: 'B', runsBat: 4, extras: 1, extrasType: ExtrasType.NO_BALL });
    assert.equal(noBall.totalRuns, 5);
    assert.equal(noBall.isLegal, false);

    const bye = normalizeBallInput({ batsman: 'A', bowler: 'B', extras: 2, extrasType: ExtrasType.BYE });
    assert.equal(bye.totalRuns, 2);
    assert.equal(bye.isLegal, true);

    const legBye = normalizeBallInput({ batsman: 'A', bowler: 'B', extras: 1, extrasType: ExtrasType.LEG_BYE });
    assert.equal(legBye.totalRuns, 1);
    assert.equal(legBye.isLegal, true);

    const wicket = normalizeBallInput({
      batsman: 'A',
      bowler: 'B',
      isWicket: true,
      wicketType: WicketType.BOWLED,
    });
    assert.equal(wicket.isWicket, true);
    assert.equal(wicket.playerOut, 'A');
    assert.equal(wicket.isLegal, true);
  });

  it('rejects invalid ball payloads', () => {
    assert.throws(() => normalizeBallInput({ batsman: '', bowler: 'B' }));
    assert.throws(() => normalizeBallInput({ batsman: 'A', bowler: 'B', runsBat: 7 }));
    assert.throws(() => normalizeBallInput({ batsman: 'A', bowler: 'B', runsBat: 1, extras: 1, extrasType: ExtrasType.WIDE }));
    assert.throws(() => normalizeBallInput({ batsman: 'A', bowler: 'B', extras: 1, extrasType: ExtrasType.NONE }));
    assert.throws(() => normalizeBallInput({ batsman: 'A', bowler: 'B', extras: 0, extrasType: ExtrasType.WIDE }));
    assert.throws(() => normalizeBallInput({ batsman: 'A', bowler: 'B', isWicket: true }));
  });

  it('locks nextOpenOver on first illegal delivery and formats completed match results', () => {
    // Only a wide bowled in over 1 => legalBalls is 0, yet over 1 has started so nextOpenOver must be 2
    const wideOnly = [
      { seq: 1, innings: 1, over: 1, totalRuns: 1, extras: 1, isWicket: false, isLegal: false },
    ];
    const liveSb = calculateMatchScoreboard(
      {
        id: 'wide-lock',
        name: 'A vs B',
        teamA: 'India',
        teamB: 'Australia',
        status: MatchStatus.LIVE,
        currentInnings: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      wideOnly,
      { maxOvers: 20 }
    );
    assert.equal(liveSb.legalBalls, 0);
    assert.equal(liveSb.nextOpenOver, 2);
    assert.equal(liveSb.result, null);

    // Completed match (Team A wins by 16 runs) => nextOpenOver is null
    const completedBalls = [
      { seq: 1, innings: 1, over: 20, totalRuns: 171, extras: 0, isWicket: false, isLegal: true },
      { seq: 2, innings: 2, over: 20, totalRuns: 155, extras: 0, isWicket: false, isLegal: true },
    ];
    const doneA = calculateMatchScoreboard(
      {
        id: 'done-a',
        name: 'India vs Australia',
        teamA: 'India',
        teamB: 'Australia',
        status: MatchStatus.COMPLETED,
        currentInnings: 2,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      completedBalls,
      { maxOvers: 20 }
    );
    assert.equal(doneA.nextOpenOver, null);
    assert.equal(doneA.result, 'India won by 16 runs');

    // Completed match (Team B wins by 6 wickets)
    const doneB = calculateMatchScoreboard(
      {
        id: 'done-b',
        name: 'India vs Australia',
        teamA: 'India',
        teamB: 'Australia',
        status: MatchStatus.COMPLETED,
        currentInnings: 2,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      [
        { seq: 1, innings: 1, over: 1, totalRuns: 10, extras: 0, isWicket: false, isLegal: true },
        { seq: 2, innings: 2, over: 1, totalRuns: 12, extras: 0, isWicket: true, isLegal: true },
        { seq: 3, innings: 2, over: 1, totalRuns: 0, extras: 0, isWicket: true, isLegal: true },
        { seq: 4, innings: 2, over: 1, totalRuns: 0, extras: 0, isWicket: true, isLegal: true },
        { seq: 5, innings: 2, over: 1, totalRuns: 0, extras: 0, isWicket: true, isLegal: true },
      ],
      { maxOvers: 20 }
    );
    assert.equal(doneB.result, 'Australia won by 6 wickets');

    // Tied match
    const tied = calculateMatchScoreboard(
      {
        id: 'done-tie',
        name: 'India vs Australia',
        teamA: 'India',
        teamB: 'Australia',
        status: MatchStatus.COMPLETED,
        currentInnings: 2,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      [
        { seq: 1, innings: 1, over: 1, totalRuns: 10, extras: 0, isWicket: false, isLegal: true },
        { seq: 2, innings: 2, over: 1, totalRuns: 10, extras: 0, isWicket: false, isLegal: true },
      ],
      { maxOvers: 20 }
    );
    assert.equal(tied.result, 'Match tied');
  });

  it('aggregates unordered balls consistently by sequence and computes scoreboard accurately', () => {
    const balls = [
      { seq: 5, innings: 1, totalRuns: 6, extras: 0, isWicket: false, isLegal: true }, // 6
      { seq: 1, innings: 1, totalRuns: 0, extras: 0, isWicket: false, isLegal: true }, // dot
      { seq: 3, innings: 1, totalRuns: 1, extras: 1, isWicket: false, isLegal: false }, // wide
      { seq: 2, innings: 1, totalRuns: 4, extras: 0, isWicket: false, isLegal: true }, // 4
      { seq: 4, innings: 1, totalRuns: 0, extras: 0, isWicket: true, isLegal: true }, // wicket
      { seq: 6, innings: 1, totalRuns: 1, extras: 1, isWicket: false, isLegal: true }, // bye
    ];

    const summary = calculateInningsSummary(balls, { maxOvers: 20 });
    assert.equal(summary.runs, 12);
    assert.equal(summary.wickets, 1);
    assert.equal(summary.extras, 2);
    assert.equal(summary.legalBalls, 5);
    assert.equal(summary.totalBalls, 6);
    assert.equal(summary.overs, '0.5');
    assert.equal(summary.runRate, 14.4); // 12 / (5/6) = 14.4
    assert.equal(summary.lastSeq, 6);

    const scoreboard = calculateMatchScoreboard(
      {
        id: 'test-match',
        name: 'A vs B',
        teamA: 'A',
        teamB: 'B',
        status: MatchStatus.LIVE,
        currentInnings: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      balls
    );
    assert.equal(scoreboard.score, 12);
    assert.equal(scoreboard.wickets, 1);
    assert.equal(scoreboard.overs, '0.5');
    assert.equal(scoreboard.lastSeq, 6);
    assert.equal(scoreboard.target, null);
  });
});
