import { getMatchBallsSince, getMatchWithScore } from '../services/match.service.js';
import { getMatchRoom } from './room.js';

const RECOVERY_PAGE_SIZE = 500;

/**
 * Manages match-specific socket subscriptions with a race-condition-proof
 * recovery-to-live handoff.
 *
 * State machine per (socket, matchId) subscription:
 *   - 'recovering': registered BEFORE querying PostgreSQL. Any live ball published
 *                   while DB recovery is in flight is buffered in `sub.buffer` (keyed by seq).
 *   - 'live':       after historical balls are emitted in ascending seq order and the
 *                   buffer is drained & deduplicated synchronously, subsequent live balls
 *                   emit directly if `seq > sub.lastSentSeq`.
 *   - 'closed':     socket left or disconnected; events are ignored.
 *
 * Designed to stay in-process for now while allowing a Redis pub/sub adapter
 * to sit in front of `publishBall` later.
 */
export const createMatchStreamManager = ({
  loadScoreboard = getMatchWithScore,
  loadBallsSince = getMatchBallsSince,
  logger = console,
} = {}) => {
  // matchId -> Set<Subscription>
  const subscriptionsByMatch = new Map();
  // socket.id -> Map<matchId, Subscription>
  const subscriptionsBySocket = new Map();

  const registerSubscription = (socket, matchId, since) => {
    const sub = {
      socket,
      matchId,
      state: 'recovering',
      lastSentSeq: since,
      buffer: new Map(),
    };

    if (!subscriptionsByMatch.has(matchId)) {
      subscriptionsByMatch.set(matchId, new Set());
    }
    subscriptionsByMatch.get(matchId).add(sub);

    if (!subscriptionsBySocket.has(socket.id)) {
      subscriptionsBySocket.set(socket.id, new Map());
    }
    subscriptionsBySocket.get(socket.id).set(matchId, sub);

    return sub;
  };

  const unregisterSubscription = (sub) => {
    if (!sub || sub.state === 'closed') {
      return;
    }

    sub.state = 'closed';
    sub.buffer.clear();

    const matchSubs = subscriptionsByMatch.get(sub.matchId);
    if (matchSubs) {
      matchSubs.delete(sub);
      if (matchSubs.size === 0) {
        subscriptionsByMatch.delete(sub.matchId);
      }
    }

    const socketSubs = subscriptionsBySocket.get(sub.socket.id);
    if (socketSubs) {
      if (socketSubs.get(sub.matchId) === sub) {
        socketSubs.delete(sub.matchId);
      }
      if (socketSubs.size === 0) {
        subscriptionsBySocket.delete(sub.socket.id);
      }
    }
  };

  const emitBallToSubscription = (sub, event, source) => {
    const seq = event?.ball?.seq;
    if (typeof seq !== 'number' || seq <= sub.lastSentSeq) {
      return false;
    }

    sub.lastSentSeq = seq;
    sub.socket.emit('ball:new', {
      matchId: sub.matchId,
      ball: event.ball,
      scoreboard: event.scoreboard ?? null,
      source,
    });
    return true;
  };

  const fetchAllBallsSince = async (matchId, since) => {
    const recovered = [];
    let cursor = since;

    while (true) {
      const page = await loadBallsSince(matchId, { since: cursor, limit: RECOVERY_PAGE_SIZE });
      if (!Array.isArray(page) || page.length === 0) {
        break;
      }

      recovered.push(...page);
      if (page.length < RECOVERY_PAGE_SIZE) {
        break;
      }

      const lastBallSeq = page[page.length - 1]?.seq;
      if (typeof lastBallSeq !== 'number' || lastBallSeq <= cursor) {
        break;
      }
      cursor = lastBallSeq;
    }

    // Defensive sort in case a custom loader returns unordered rows
    recovered.sort((a, b) => a.seq - b.seq);
    return recovered;
  };

  const safeEmitError = (socket, err, fallbackCode = 'SOCKET_ERROR') => {
    const isOperational = Boolean(err?.isOperational);
    socket.emit('match:error', {
      code: isOperational && err.code ? err.code : fallbackCode,
      message: isOperational ? err.message : 'Unable to process match subscription',
    });
  };

  const unsubscribeFromMatch = async (socket, matchId) => {
    const socketSubs = subscriptionsBySocket.get(socket.id);
    const sub = socketSubs?.get(matchId);
    if (!sub) {
      return false;
    }

    unregisterSubscription(sub);
    await socket.leave(getMatchRoom(matchId));
    return true;
  };

  const unsubscribeAll = (socket) => {
    const socketSubs = subscriptionsBySocket.get(socket.id);
    if (!socketSubs) {
      return;
    }

    for (const sub of [...socketSubs.values()]) {
      unregisterSubscription(sub);
    }
  };

  const subscribeToMatch = async (socket, { matchId, since = 0 }) => {
    if (!socket.connected) {
      return { ok: false, reason: 'DISCONNECTED' };
    }

    // Cleanly replace an existing subscription for the same (socket, matchId)
    await unsubscribeFromMatch(socket, matchId);

    // 1. Register in 'recovering' state and join room BEFORE querying DB
    //    so any live balls arriving during recovery are captured in `sub.buffer`.
    const sub = registerSubscription(socket, matchId, since);
    await socket.join(getMatchRoom(matchId));

    try {
      // 2. Recover authoritative scoreboard + all missed balls from PostgreSQL
      const scoreboard = await loadScoreboard(matchId);
      const historicalBalls = await fetchAllBallsSince(matchId, since);

      // Socket disconnected or replaced while DB recovery was in flight
      if (sub.state !== 'recovering' || !socket.connected) {
        unregisterSubscription(sub);
        return { ok: false, reason: 'CANCELLED' };
      }

      // 3. Emit historical balls in strictly ascending sequence order
      const initialSyncLastSeq =
        historicalBalls.length > 0 ? historicalBalls[historicalBalls.length - 1].seq : since;

      socket.emit('match:sync', {
        matchId,
        since,
        recoveredCount: historicalBalls.length,
        lastSeq: initialSyncLastSeq,
        scoreboard,
      });

      for (const ball of historicalBalls) {
        emitBallToSubscription(sub, { ball, scoreboard: null }, 'recovery');
      }

      // 4. Drain any live balls buffered during recovery in ascending seq order,
      //    then flip state to 'live' synchronously (no awaits => no race window).
      const bufferedEvents = [...sub.buffer.values()].sort((a, b) => a.ball.seq - b.ball.seq);
      sub.buffer.clear();

      for (const bufferedEvent of bufferedEvents) {
        emitBallToSubscription(sub, bufferedEvent, 'live');
      }

      sub.state = 'live';

      return {
        ok: true,
        matchId,
        lastSeq: sub.lastSentSeq,
        recoveredCount: historicalBalls.length,
      };
    } catch (err) {
      unregisterSubscription(sub);
      await Promise.resolve(socket.leave(getMatchRoom(matchId))).catch(() => {});
      if (socket.connected) {
        safeEmitError(socket, err, 'RECOVERY_FAILED');
      }
      if (!err?.isOperational) {
        logger.error?.(`[SOCKET] Recovery failed for match "${matchId}":`, err?.message || err);
      }
      return { ok: false, reason: err?.code || 'RECOVERY_FAILED' };
    }
  };

  /**
   * Synchronously routes a post-commit ball event to all active subscriptions
   * for `event.match.id`. Never awaits network I/O.
   */
  const deliverBallEvent = (event) => {
    const matchId = event?.match?.id || event?.ball?.matchId;
    const seq = event?.ball?.seq;
    if (!matchId || typeof seq !== 'number') {
      return;
    }

    const matchSubs = subscriptionsByMatch.get(matchId);
    if (!matchSubs || matchSubs.size === 0) {
      return;
    }

    for (const sub of matchSubs) {
      if (sub.state === 'closed') {
        continue;
      }

      if (sub.state === 'recovering') {
        // Deduplicate by sequence number while recovery is in progress
        if (!sub.buffer.has(seq)) {
          sub.buffer.set(seq, event);
        }
        continue;
      }

      // state === 'live'
      try {
        emitBallToSubscription(sub, event, 'live');
      } catch (err) {
        logger.error?.(
          `[SOCKET] Failed to emit ball seq=${seq} to socket ${sub.socket.id}:`,
          err?.message || err
        );
      }
    }
  };

  /**
   * Non-blocking publisher suitable for `setBallPublisher(...)`.
   * Schedules delivery on a microtask so the simulator never waits on socket work.
   */
  const publishBall = (event) => {
    queueMicrotask(() => {
      try {
        deliverBallEvent(event);
      } catch (err) {
        logger.error?.('[SOCKET] Unexpected error publishing ball event:', err?.message || err);
      }
    });
  };

  const resetMatchSubscribers = (matchId, scoreboard) => {
    const matchSubs = subscriptionsByMatch.get(matchId);
    if (!matchSubs || matchSubs.size === 0) {
      return;
    }

    for (const sub of matchSubs) {
      if (sub.state === 'closed') {
        continue;
      }
      sub.lastSentSeq = 0;
      sub.buffer.clear();
      try {
        sub.socket.emit('match:reset', {
          matchId,
          scoreboard: scoreboard ?? null,
        });
      } catch (err) {
        logger.error?.(
          `[SOCKET] Failed to emit match:reset to socket ${sub.socket.id}:`,
          err?.message || err
        );
      }
    }
  };

  const getSubscriberCount = (matchId) => subscriptionsByMatch.get(matchId)?.size ?? 0;

  return {
    subscribeToMatch,
    unsubscribeFromMatch,
    unsubscribeAll,
    deliverBallEvent,
    publishBall,
    resetMatchSubscribers,
    getSubscriberCount,
  };
};
