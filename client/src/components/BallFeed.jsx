import { useState } from 'react';

const PAGE_SIZE = 30;

const getBallBadge = (ball) => {
  if (ball.isWicket) return { label: 'W', className: 'ball-w' };
  if (ball.extrasType === 'WIDE') return { label: 'WD', className: 'ball-ext' };
  if (ball.extrasType === 'NO_BALL') return { label: 'NB', className: 'ball-ext' };
  if (ball.extrasType === 'BYE') return { label: `${ball.extras}B`, className: 'ball-ext' };
  if (ball.extrasType === 'LEG_BYE') return { label: `${ball.extras}LB`, className: 'ball-ext' };
  if (ball.runsBat === 6) return { label: '6', className: 'ball-6' };
  if (ball.runsBat === 4) return { label: '4', className: 'ball-4' };
  return { label: String(ball.totalRuns), className: 'ball-normal' };
};

const describeBall = (ball) => {
  if (ball.isWicket) {
    return `${ball.playerOut || ball.batsman} OUT (${ball.wicketType || 'WICKET'})!`;
  }
  if (ball.extrasType !== 'NONE') {
    return `${ball.extrasType.replace('_', ' ')} (+${ball.extras}${ball.runsBat ? ` + ${ball.runsBat} bat` : ''})`;
  }
  if (ball.runsBat === 6) return 'SIX! Maximum!';
  if (ball.runsBat === 4) return 'FOUR! Boundary!';
  if (ball.runsBat === 0) return 'Dot ball.';
  return `${ball.runsBat} run${ball.runsBat > 1 ? 's' : ''}.`;
};

export function BallFeed({ balls, commentaryBySeq, loading }) {
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const reversed = [...balls].sort((a, b) => b.seq - a.seq);
  const visible = reversed.slice(0, visibleCount);
  const remaining = reversed.length - visible.length;

  return (
    <section className="card" aria-label="Ball-by-ball commentary">
      <div className="card-header">
        <h2>Ball-by-Ball</h2>
        <span className="card-meta">{balls.length} deliveries</span>
      </div>

      {loading ? (
        <div className="stack">
          <div className="skeleton skeleton-row" />
          <div className="skeleton skeleton-row" />
          <div className="skeleton skeleton-row" />
        </div>
      ) : reversed.length === 0 ? (
        <p className="empty-state">Waiting for the first delivery…</p>
      ) : (
        <>
          <ul className="ball-list">
            {visible.map((ball) => {
              const badge = getBallBadge(ball);
              const aiLine = commentaryBySeq[ball.seq];
              return (
                <li key={ball.seq} className="ball-item">
                  <div className={`ball-badge ${badge.className}`} aria-label={badge.label}>
                    {badge.label}
                  </div>
                  <div className="ball-body">
                    <div className="ball-meta">
                      <span className="ball-over">
                        Inn {ball.innings} · {ball.over}.{ball.ball}
                      </span>
                      <span className="ball-matchup">
                        {ball.bowler} to {ball.batsman}
                      </span>
                      <span className="ball-seq">#{ball.seq}</span>
                    </div>
                    <p className="ball-desc">{describeBall(ball)}</p>
                    {aiLine && <p className="ball-ai">{aiLine}</p>}
                  </div>
                </li>
              );
            })}
          </ul>
          {remaining > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm show-more-btn"
              onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
            >
              Show older deliveries ({remaining} more)
            </button>
          )}
        </>
      )}
    </section>
  );
}