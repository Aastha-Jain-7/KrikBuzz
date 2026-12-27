import { useEffect, useRef, useState } from 'react';
import { matchApi } from '../lib/api.js';

const formatTime = (iso) => {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
};

export function FanChatPanel({ matchId, user, messages, loading, onMessageSent, onOpenAuth }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const logRef = useRef(null);

  useEffect(() => {
    const el = logRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length]);

  const handleSend = async (e) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || !matchId) return;

    setSending(true);
    setError('');
    try {
      const res = await matchApi.sendChat(matchId, trimmed);
      setText('');
      if (res?.message) {
        onMessageSent?.(res.message);
      }
    } catch (err) {
      setError(err.message || 'Could not send message');
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="card" aria-label="Live fan chat">
      <div className="card-header">
        <h2>Fan Chat</h2>
        <span className="card-meta">AI moderated</span>
      </div>

      <div ref={logRef} className="chat-log" role="log" aria-live="polite">
        {loading ? (
          <div className="skeleton skeleton-row" />
        ) : messages.length === 0 ? (
          <p className="empty-state">No messages yet. Start the banter!</p>
        ) : (
          messages.map((m) => (
            <div key={m.id} className={`chat-msg ${user?.id === m.userId ? 'chat-mine' : ''}`}>
              <div className="chat-meta">
                <span className="chat-sender">{m.senderName}</span>
                <span className="chat-time">{formatTime(m.createdAt)}</span>
              </div>
              <p className="chat-text">{m.text}</p>
            </div>
          ))
        )}
      </div>

      {error && <p className="inline-error" role="alert">{error}</p>}

      {!user ? (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenAuth('login')}>
          Log in as Fan to chat
        </button>
      ) : user.role !== 'FAN' ? (
        <p className="helper-text">Only Fan accounts can post in live chat.</p>
      ) : (
        <form onSubmit={handleSend} className="chat-form">
          <label className="sr-only" htmlFor="chat-input">Chat message</label>
          <input
            id="chat-input"
            type="text"
            maxLength={300}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Share your reaction…"
            disabled={sending}
          />
          <button type="submit" className="btn btn-primary btn-sm" disabled={sending || !text.trim()}>
            {sending ? 'Sending…' : 'Send'}
          </button>
        </form>
      )}
    </section>
  );
}