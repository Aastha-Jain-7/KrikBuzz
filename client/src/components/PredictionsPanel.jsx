import { useState } from 'react';
import { matchApi } from '../lib/api.js';

const BUCKETS = ['0-5', '6-10', '11+'];

export function PredictionsPanel({
  match,
  user,
  myPredictions,
  lockedNotice,
  onSubmitted,
  onOpenAuth,
}) {
  const currentInnings = match?.currentInnings ?? 1;
  const completedOvers = Math.floor((match?.legalBalls ?? 0) / 6);
  const nextOpenOver = completedOvers + 1 + ((match?.legalBalls ?? 0) % 6 > 0 ? 1 : 0);

  const [bucket, setBucket] = useState('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const alreadyPredicted = myPredictions.find(
    (p) => p.innings === currentInnings && p.over === nextOpenOver
  );

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!match) return;
    setError('');
    setSuccess('');
    setSubmitting(true);
    try {
      const res = await matchApi.submitPrediction(match.id, {
        innings: currentInnings,
        over: nextOpenOver,
        bucket,
      });
      setSuccess(`Locked in "${res.prediction.bucket}" for Inn ${currentInnings}, Over ${nextOpenOver}.`);
      onSubmitted?.(res.prediction);
    } catch (err) {
      setError(err.message || 'Could not submit prediction');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="card" aria-label="Over predictions">
      <div className="card-header">
        <h2>Predict Over Runs</h2>
        <span className="card-meta">
          Inn {currentInnings} · Over {nextOpenOver}
        </span>
      </div>

      <p className="helper-text">
        Exact bucket: <strong>10 pts</strong> · Adjacent: <strong>3 pts</strong> · Miss: <strong>0 pts</strong>
      </p>

      {lockedNotice && (
        <div className="notice-banner" role="status">
          {lockedNotice}
        </div>
      )}

      {!user ? (
        <div className="auth-callout">
          <p>Log in or sign up as a Fan to predict runs for the next over.</p>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenAuth('login')}>
            Log in to Predict
          </button>
        </div>
      ) : user.role !== 'FAN' ? (
        <p className="empty-state">Admin accounts cannot submit fan predictions.</p>
      ) : match?.status === 'COMPLETED' ? (
        <p className="empty-state">Match completed. Predictions are closed.</p>
      ) : alreadyPredicted ? (
        <div className="notice-banner notice-success">
          Your pick for Inn {currentInnings}, Over {nextOpenOver}: <strong>{alreadyPredicted.bucket}</strong>
          {alreadyPredicted.pointsAwarded !== null
            ? ` · Awarded ${alreadyPredicted.pointsAwarded} pts`
            : ' · Awaiting over completion'}
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="stack">
          <div className="bucket-grid" role="radiogroup" aria-label="Predicted runs bucket">
            {BUCKETS.map((b) => (
              <button
                key={b}
                type="button"
                role="radio"
                aria-checked={bucket === b}
                className={`bucket-btn ${bucket === b ? 'active' : ''}`}
                onClick={() => setBucket(b)}
              >
                {b} runs
              </button>
            ))}
          </div>

          {error && <p className="inline-error" role="alert">{error}</p>}
          {success && <p className="inline-success" role="status">{success}</p>}

          <button type="submit" className="btn btn-primary" disabled={submitting || !match}>
            {submitting ? 'Submitting…' : `Submit Prediction for Over ${nextOpenOver}`}
          </button>
        </form>
      )}

      {myPredictions.length > 0 && (
        <div className="my-predictions">
          <h3>Your Predictions</h3>
          <ul className="mini-list">
            {[...myPredictions].reverse().slice(0, 6).map((p) => (
              <li key={p.id} className="mini-item">
                <span>
                  Inn {p.innings} · Ov {p.over} — <strong>{p.bucket}</strong>
                </span>
                <span className={p.pointsAwarded !== null ? 'pts-awarded' : 'muted'}>
                  {p.pointsAwarded !== null ? `${p.pointsAwarded} pts (${p.actualRuns} runs)` : 'Pending'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
