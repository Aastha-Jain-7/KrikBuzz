export function Navbar({ user, onOpenAuth, onLogout, connectionState, matches, activeMatchId, onSelectMatch }) {
  const statusLabel =
    connectionState === 'live'
      ? 'LIVE STREAM'
      : connectionState === 'reconnecting'
        ? 'RECONNECTING'
        : 'OFFLINE';

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">KB</span>
          <div>
            <span className="brand-name">KrikBuzz Live</span>
            <span className={`conn-pill conn-${connectionState}`} role="status">
              <span className="conn-dot" aria-hidden="true" />
              {statusLabel}
            </span>
          </div>
        </div>

        <div className="topbar-actions">
          {matches.length > 1 && (
            <label className="sr-only" htmlFor="match-select">Select match</label>
          )}
          {matches.length > 1 && (
            <select
              id="match-select"
              className="match-select"
              value={activeMatchId}
              onChange={(e) => onSelectMatch(e.target.value)}
            >
              {matches.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.teamA} vs {m.teamB} ({m.status})
                </option>
              ))}
            </select>
          )}

          {user ? (
            <div className="user-chip">
              <span className="user-name">{user.name}</span>
              <span className="user-role">{user.role}</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={onLogout}>
                Log out
              </button>
            </div>
          ) : (
            <div className="auth-buttons">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenAuth('login')}>
                Log in
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenAuth('signup')}>
                Sign up
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
