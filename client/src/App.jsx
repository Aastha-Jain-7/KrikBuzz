import { useCallback, useEffect, useRef, useState } from 'react';
import { AskMatchPanel } from './components/AskMatchPanel.jsx';
import { AuthModal } from './components/AuthModal.jsx';
import { BallFeed } from './components/BallFeed.jsx';
import { FanChatPanel } from './components/FanChatPanel.jsx';
import { LeaderboardPanel } from './components/LeaderboardPanel.jsx';
import { Navbar } from './components/Navbar.jsx';
import { PredictionsPanel } from './components/PredictionsPanel.jsx';
import { Scoreboard } from './components/Scoreboard.jsx';
import { useAuth } from './context/AuthContext.jsx';
import { matchApi } from './lib/api.js';
import { createMatchSocket } from './lib/socket.js';

const CACHE_KEY = 'krikbuzz_last_scoreboard';

const readCachedScoreboard = () => {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const writeCachedScoreboard = (scoreboard) => {
  try {
    if (scoreboard) {
      localStorage.setItem(CACHE_KEY, JSON.stringify(scoreboard));
    }
  } catch {
    // Ignore storage errors
  }
};

const mergeBallsOrdered = (prev, incoming) => {
  const map = new Map();
  for (const b of prev) map.set(b.seq, b);
  for (const b of incoming) map.set(b.seq, b);
  return [...map.values()].sort((a, b) => a.seq - b.seq);
};

export default function App() {
  const { user, logout } = useAuth();
  const [matches, setMatches] = useState([]);
  const [activeMatchId, setActiveMatchId] = useState('');
  const [scoreboard, setScoreboard] = useState(null);
  const [isOfflineCache, setIsOfflineCache] = useState(false);
  const [balls, setBalls] = useState([]);
  const [commentaryBySeq, setCommentaryBySeq] = useState({});
  const [leaderboard, setLeaderboard] = useState([]);
  const [myPredictions, setMyPredictions] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const [lockedNotice, setLockedNotice] = useState('');
  const [connectionState, setConnectionState] = useState('reconnecting');
  const [loadingBalls, setLoadingBalls] = useState(true);
  const [loadingLeaderboard, setLoadingLeaderboard] = useState(true);
  const [loadingChat, setLoadingChat] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [slowStart, setSlowStart] = useState(false);
  const [authModalMode, setAuthModalMode] = useState(null);

  const lastSeqRef = useRef(0);
  const socketRef = useRef(null);

  // Inform first-time visitors if backend is waking from free-tier sleep
  useEffect(() => {
    if (scoreboard || loadError) {
      return undefined;
    }
    const timer = setTimeout(() => setSlowStart(true), 4500);
    return () => clearTimeout(timer);
  }, [scoreboard, loadError]);

  // Load match list on mount (with offline fallback to cached scoreboard)
  useEffect(() => {
    let active = true;
    matchApi
      .list()
      .then((res) => {
        if (!active) return;
        const list = res.matches || [];
        setMatches(list);
        setLoadError('');
        setSlowStart(false);
        if (list.length > 0) {
          const demo = list.find((m) => m.id === 'demo') || list[0];
          setActiveMatchId(demo.id);
          setScoreboard(demo);
          setIsOfflineCache(false);
          writeCachedScoreboard(demo);
        }
      })
      .catch((err) => {
        if (!active) return;
        setSlowStart(false);
        const cached = readCachedScoreboard();
        if (cached) {
          setMatches([cached]);
          setActiveMatchId(cached.id);
          setScoreboard(cached);
          setIsOfflineCache(true);
          setConnectionState('offline');
        } else {
          setLoadError(err.message || 'Unable to load matches');
        }
      });

    return () => {
      active = false;
    };
  }, []);

  // Load user's own predictions when logged in or match changes
  const refreshMyPredictions = useCallback(async (matchId) => {
    if (!matchId || !user) {
      setMyPredictions([]);
      return;
    }
    try {
      const res = await matchApi.myPredictions(matchId);
      setMyPredictions(res.predictions || []);
    } catch {
      // Ignore if unauthorized/offline
    }
  }, [user]);

  useEffect(() => {
    if (!activeMatchId || !user) {
      return undefined;
    }
    let active = true;
    matchApi
      .myPredictions(activeMatchId)
      .then((res) => {
        if (active) setMyPredictions(res.predictions || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [activeMatchId, user]);

  const handleSelectMatch = useCallback((nextId) => {
    if (nextId === activeMatchId) return;
    lastSeqRef.current = 0;
    const nextMatch = matches.find((m) => m.id === nextId) || null;
    setActiveMatchId(nextId);
    setScoreboard(nextMatch);
    setBalls([]);
    setCommentaryBySeq({});
    setLeaderboard([]);
    setChatMessages([]);
    setMyPredictions([]);
    setLockedNotice('');
    setLoadError('');
    setLoadingBalls(true);
    setLoadingLeaderboard(true);
    setLoadingChat(true);
  }, [activeMatchId, matches]);

  const handleLogout = useCallback(() => {
    logout();
    setMyPredictions([]);
  }, [logout]);

  const handleChatMessageSent = useCallback((msg) => {
    if (!msg?.id || msg.matchId !== activeMatchId) return;
    setChatMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
  }, [activeMatchId]);

  const handlePredictionSubmitted = useCallback((pred) => {
    if (!pred?.id) return;
    setMyPredictions((prev) => (prev.some((p) => p.id === pred.id) ? prev : [...prev, pred]));
  }, []);

  // Connect Socket.IO and fetch initial leaderboard + chat for activeMatchId
  useEffect(() => {
    if (!activeMatchId) return undefined;

    let active = true;
    lastSeqRef.current = 0;

    matchApi
      .leaderboard(activeMatchId)
      .then((res) => active && setLeaderboard(res.leaderboard || []))
      .catch(() => {})
      .finally(() => active && setLoadingLeaderboard(false));

    matchApi
      .chatHistory(activeMatchId, 50)
      .then((res) => active && setChatMessages(res.messages || []))
      .catch(() => {})
      .finally(() => active && setLoadingChat(false));

    const socket = createMatchSocket();
    socketRef.current = socket;

    const joinRoom = () => {
      socket.emit('match:join', { matchId: activeMatchId, since: lastSeqRef.current });
    };

    socket.on('connect', () => {
      setConnectionState('live');
      setIsOfflineCache(false);
      setLoadError('');
      setSlowStart(false);
      joinRoom();
    });

    socket.on('disconnect', () => {
      setConnectionState('reconnecting');
    });

    socket.on('connect_error', () => {
      setConnectionState('offline');
    });

    socket.on('match:error', (payload) => {
      if (payload?.message) {
        setLoadError(payload.message);
      }
      setLoadingBalls(false);
    });

    socket.on('match:sync', (payload) => {
      if (payload.matchId !== activeMatchId) return;
      if (payload.scoreboard) {
        // If match rotated/reset while disconnected, clear stale local feed cleanly
        if (typeof payload.scoreboard.lastSeq === 'number' && payload.scoreboard.lastSeq < lastSeqRef.current) {
          lastSeqRef.current = payload.scoreboard.lastSeq;
          setBalls([]);
          setCommentaryBySeq({});
          setLockedNotice('');
        }
        setScoreboard(payload.scoreboard);
        writeCachedScoreboard(payload.scoreboard);
      }
      setLoadingBalls(false);
    });

    socket.on('match:reset', (payload) => {
      if (payload.matchId !== activeMatchId) return;
      lastSeqRef.current = 0;
      setBalls([]);
      setCommentaryBySeq({});
      setLeaderboard([]);
      setChatMessages([]);
      setMyPredictions([]);
      setLockedNotice('New live demo match started!');
      if (payload.scoreboard) {
        setScoreboard(payload.scoreboard);
        setMatches((prev) =>
          prev.map((m) => (m.id === payload.matchId ? payload.scoreboard : m))
        );
        writeCachedScoreboard(payload.scoreboard);
      }
    });

    socket.on('ball:new', (payload) => {
      if (payload.matchId !== activeMatchId || !payload.ball) return;
      if (payload.ball.seq > lastSeqRef.current) {
        lastSeqRef.current = payload.ball.seq;
      }
      setBalls((prev) => mergeBallsOrdered(prev, [payload.ball]));
      if (payload.scoreboard) {
        setScoreboard(payload.scoreboard);
        writeCachedScoreboard(payload.scoreboard);
      }
    });

    socket.on('ball:commentary', (payload) => {
      if (payload.matchId !== activeMatchId) return;
      setCommentaryBySeq((prev) => ({ ...prev, [payload.seq]: payload.commentary }));
    });

    socket.on('predictions:locked', (payload) => {
      if (payload.matchId !== activeMatchId) return;
      setLockedNotice(`Predictions locked for Innings ${payload.innings}, Over ${payload.over}.`);
    });

    socket.on('predictions:finalized', (payload) => {
      if (payload.matchId !== activeMatchId) return;
      setLockedNotice(
        `Over ${payload.over} finalized: ${payload.actualRuns} runs (${payload.actualBucket}).`
      );
      refreshMyPredictions(activeMatchId);
    });

    socket.on('leaderboard:updated', (payload) => {
      if (payload.matchId !== activeMatchId) return;
      setLeaderboard(payload.leaderboard || []);
    });

    socket.on('chat:message', (msg) => {
      if (msg.matchId !== activeMatchId) return;
      setChatMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
    });

    socket.connect();

    return () => {
      active = false;
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    };
  }, [activeMatchId, refreshMyPredictions]);

  return (
    <div className="app">
      <Navbar
        user={user}
        onOpenAuth={(mode) => setAuthModalMode(mode)}
        onLogout={handleLogout}
        connectionState={connectionState}
        matches={matches}
        activeMatchId={activeMatchId}
        onSelectMatch={handleSelectMatch}
      />

      <main className="container">
        {loadError && (
          <div className="card error-banner" role="alert">
            {loadError}
          </div>
        )}

        {slowStart && !scoreboard && !loadError && (
          <div className="card cold-start-note" role="status">
            Waking up the live backend server… this can take up to 35 seconds on a free-tier cold start.
          </div>
        )}

        <Scoreboard
          key={activeMatchId || 'loading'}
          match={scoreboard}
          isOfflineCache={isOfflineCache}
        />

        <div className="main-grid">
          <div className="col-primary">
            <BallFeed
              key={`balls-${activeMatchId || 'loading'}`}
              balls={balls}
              commentaryBySeq={commentaryBySeq}
              loading={loadingBalls}
            />
            <AskMatchPanel
              key={`ask-${activeMatchId || 'loading'}`}
              matchId={activeMatchId}
              user={user}
              onOpenAuth={(mode) => setAuthModalMode(mode)}
            />
          </div>

          <div className="col-secondary">
            <PredictionsPanel
              key={`pred-${activeMatchId || 'loading'}-${scoreboard?.currentInnings ?? 1}-${scoreboard?.nextOpenOver ?? 'closed'}`}
              match={scoreboard}
              balls={balls}
              user={user}
              myPredictions={myPredictions}
              lockedNotice={lockedNotice}
              onSubmitted={handlePredictionSubmitted}
              onOpenAuth={(mode) => setAuthModalMode(mode)}
            />
            <LeaderboardPanel
              leaderboard={leaderboard}
              currentUserId={user?.id}
              loading={loadingLeaderboard}
            />
            <FanChatPanel
              key={`chat-${activeMatchId || 'loading'}`}
              matchId={activeMatchId}
              user={user}
              messages={chatMessages}
              loading={loadingChat}
              onMessageSent={handleChatMessageSent}
              onOpenAuth={(mode) => setAuthModalMode(mode)}
            />
          </div>
        </div>
      </main>

      {authModalMode && (
        <AuthModal
          mode={authModalMode}
          onSwitchMode={setAuthModalMode}
          onClose={() => setAuthModalMode(null)}
        />
      )}
    </div>
  );
}