import { useState } from 'react';
import { matchApi } from '../lib/api.js';

export function Scoreboard({ match, isOfflineCache }) {
  const [summaryByInnings, setSummaryByInnings] = useState({});
  const [summaryInnings, setSummaryInnings] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState('');

  if (!match) {
    return (
      <section className="card scoreboard-card">
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-score" />
      </section>
    );
  }

  const isCompleted = match.status === 'COMPLETED';
  const hasInnings2 = match.currentInnings === 2 || (match.innings2?.totalBalls ?? 0) > 0;
  const battingTeam = match.currentInnings === 2 ? match.teamB : match.teamA;
  const bowlingTeam = match.currentInnings === 2 ? match.teamA : match.teamB;
  const selectedInnings = summaryInnings ?? match.currentInnings;
  const activeSummary = summaryByInnings[selectedInnings] || null;

  const handleLoadSummary = async (inningsToLoad) => {
    setSummaryInnings(inningsToLoad);
    if (summaryByInnings[inningsToLoad]) {
      setSummaryError('');
      return;
    }

    setSummaryLoading(true);
    setSummaryError('');
    try {
      const res = await matchApi.inningsSummary(match.id, inningsToLoad);
      setSummaryByInnings((prev) => ({ ...prev, [inningsToLoad]: res.highlights }));
    } catch (err) {
      setSummaryError(err.message || 'Unable to generate innings summary');
    } finally {
      setSummaryLoading(false);
    }
  };

  return (
    <section className="card scoreboard-card" aria-label="Live scoreboard">
      <div className="scoreboard-top">
        <div>
          <span className={`status-badge status-${match.status.toLowerCase()}`}>
            {match.status}
          </span>
          {isOfflineCache && (
            <span className="status-badge status-offline">CACHED OFFLINE</span>
          )}
          <h1 className="match-title">{match.teamA} vs {match.teamB}</h1>
          <p className="match-subtitle">
            {match.name} · {isCompleted ? 'Match Final' : `Innings ${match.currentInnings}`}
          </p>
          {isCompleted && match.result && (
            <p className="match-result-banner" role="status">{match.result}</p>
          )}
        </div>

        <div className="score-block">
          <div className="batting-label">
            {isCompleted ? `${battingTeam} (Final)` : `${battingTeam} batting`}
          </div>
          <div className="score-main">
            {match.score}
            <span className="score-sep">/</span>
            {match.wickets}
          </div>
          <div className="score-meta">
            <span>{match.overs} ov</span>
            <span>RR {Number(match.runRate ?? 0).toFixed(2)}</span>
            {match.target ? <span>Target {match.target}</span> : null}
          </div>
        </div>
      </div>

      <div className="scoreboard-footer">
        <div className="innings-pills">
          <span className="innings-pill">
            Inn 1: {match.innings1?.runs ?? 0}/{match.innings1?.wickets ?? 0} ({match.innings1?.overs ?? '0.0'})
          </span>
          {hasInnings2 ? (
            <span className="innings-pill">
              Inn 2: {match.innings2?.runs ?? 0}/{match.innings2?.wickets ?? 0} ({match.innings2?.overs ?? '0.0'})
            </span>
          ) : null}
          {!isCompleted && (
            <span className="innings-pill muted">Bowling: {bowlingTeam}</span>
          )}
        </div>

        <div className="summary-actions">
          {hasInnings2 ? (
            <>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => handleLoadSummary(1)}
                disabled={summaryLoading}
              >
                {summaryLoading && selectedInnings === 1 ? 'Summarizing…' : 'AI Summary · Inn 1'}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => handleLoadSummary(2)}
                disabled={summaryLoading}
              >
                {summaryLoading && selectedInnings === 2 ? 'Summarizing…' : 'AI Summary · Inn 2'}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => handleLoadSummary(1)}
              disabled={summaryLoading}
            >
              {summaryLoading ? 'Summarizing…' : 'AI Innings Summary'}
            </button>
          )}
        </div>
      </div>

      {summaryError && <p className="inline-error">{summaryError}</p>}
      {activeSummary && (
        <div className="summary-box">
          <h3>Innings {selectedInnings} Highlights</h3>
          <pre className="summary-text">{activeSummary}</pre>
        </div>
      )}
    </section>
  );
}