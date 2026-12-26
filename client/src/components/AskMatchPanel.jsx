import { useState } from 'react';
import { matchApi } from '../lib/api.js';

export function AskMatchPanel({ matchId, user, onOpenAuth }) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleAsk = async (e) => {
    e.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || !matchId) return;

    setLoading(true);
    setError('');
    try {
      const res = await matchApi.askMatch(matchId, trimmed);
      setAnswer(res);
    } catch (err) {
      setError(err.message || 'Unable to answer right now');
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="card" aria-label="Ask the Match AI">
      <div className="card-header">
        <h2>Ask the Match</h2>
        <span className="card-meta">Grounded in DB facts</span>
      </div>

      {!user ? (
        <div className="auth-callout">
          <p>Log in to ask factual questions about this match.</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenAuth('login')}>
            Log in
          </button>
        </div>
      ) : (
        <form onSubmit={handleAsk} className="stack">
          <label className="sr-only" htmlFor="ask-input">Ask a question about the match</label>
          <div className="chat-form">
            <input
              id="ask-input"
              type="text"
              maxLength={300}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="e.g. Who scored the most runs so far?"
              disabled={loading}
            />
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={loading || question.trim().length < 3}
            >
              {loading ? 'Thinking…' : 'Ask'}
            </button>
          </div>
        </form>
      )}

      {error && <p className="inline-error" role="alert">{error}</p>}
      {answer && (
        <div className="answer-box">
          <p className="answer-q">Q: {answer.question}</p>
          <p className="answer-a">{answer.answer}</p>
        </div>
      )}
    </section>
  );
}
