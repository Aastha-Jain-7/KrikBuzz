export function LeaderboardPanel({ leaderboard, currentUserId, loading }) {
  return (
    <section className="card" aria-label="Live leaderboard">
      <div className="card-header">
        <h2>Leaderboard</h2>
        <span className="card-meta">{leaderboard.length} players</span>
      </div>

      {loading ? (
        <div className="stack">
          <div className="skeleton skeleton-row" />
          <div className="skeleton skeleton-row" />
        </div>
      ) : leaderboard.length === 0 ? (
        <p className="empty-state">No predictions scored yet. Make the first pick!</p>
      ) : (
        <div className="table-wrap">
          <table className="lb-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Fan</th>
                <th className="num">Pts</th>
                <th className="num">Exact</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.map((row) => {
                const isMe = currentUserId && row.userId === currentUserId;
                return (
                  <tr key={row.userId} className={isMe ? 'lb-me' : ''}>
                    <td className="rank-cell">{row.rank}</td>
                    <td>
                      {row.name}
                      {isMe && <span className="you-tag">YOU</span>}
                    </td>
                    <td className="num pts-cell">{row.totalPoints}</td>
                    <td className="num">{row.correctPredictions}</td>
                    <td className="num muted">{row.totalPredictions}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
