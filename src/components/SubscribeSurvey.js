import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { useAuth } from './AuthContext';
import { getApiUrl } from '../utils/getApiUrl';

// One-question survey for paying subscribers: "What made you subscribe?"
// The server decides when it's time (a few weeks after they started paying, not answered yet);
// this card asks it once. "Not now" waits a week and gives up after two skips.
// Answers show on the admin page (Beta Admin › Why people subscribe).

const API_URL = getApiUrl();

// Keep the keys in sync with ANSWERS in server/src/routes/surveyRoutes.js.
export const SUBSCRIBE_SURVEY_OPTIONS = [
  { key: 'unlimited_logging', label: 'Unlimited match logging' },
  { key: 'stats_insights', label: 'Deeper stats and insights (Rally Insights, Coach Tips)' },
  { key: 'streaming', label: 'Streaming matches with the live score' },
  { key: 'match_summaries', label: "Match summaries for my player" },
  { key: 'recruiting', label: 'The recruiting card' },
  { key: 'beach', label: 'Beach volleyball' },
  { key: 'brain_break', label: 'Brain Break games' },
  { key: 'team_coach', label: 'Stats for my whole team or club' },
  { key: 'support', label: 'To support Loggerhead' },
  { key: 'sale', label: 'A sale or discount' },
  { key: 'other', label: 'Something else' },
];

const STORE_KEY = 'lh_why_subscribe_v1';
const DAY_MS = 24 * 60 * 60 * 1000;
const SKIP_WAIT_DAYS = 7;
const MAX_SKIPS = 2;

const load = () => { try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { return {}; } };
const save = (s) => { try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch {} };

const platform = () => {
  try {
    const p = window.Capacitor?.getPlatform?.();
    return p === 'ios' || p === 'android' ? p : 'web';
  } catch { return 'web'; }
};

// Paying subscriber (not a gift or admin account): same rule as the server.
const isPaying = (user) => {
  const sub = user?.subscription || {};
  const end = sub.current_period_end ? new Date(sub.current_period_end) : null;
  return ['active', 'canceling'].includes(sub.status) && !!end && end > new Date();
};

export default function SubscribeSurvey({ style }) {
  const { user, token } = useAuth();
  const [visible, setVisible] = useState(false);
  const [answer, setAnswer] = useState('');
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [thanks, setThanks] = useState(false);

  // Shuffle the choices (keeping "Something else" last) so their order doesn't steer the answers.
  const options = useMemo(() => {
    const main = SUBSCRIBE_SURVEY_OPTIONS.filter((o) => o.key !== 'other');
    for (let i = main.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [main[i], main[j]] = [main[j], main[i]];
    }
    return [...main, SUBSCRIBE_SURVEY_OPTIONS.find((o) => o.key === 'other')];
  }, []);

  const paying = isPaying(user);
  useEffect(() => {
    if (!token || !paying) return undefined;
    const s = load();
    const now = Date.now();
    if (s.done || (s.skips || 0) >= MAX_SKIPS) return undefined;
    if (s.skippedAt && now - s.skippedAt < SKIP_WAIT_DAYS * DAY_MS) return undefined;
    if (s.checkedAt && now - s.checkedAt < DAY_MS) return undefined; // ask the server at most once a day
    let cancelled = false;
    axios
      .get(`${API_URL}/api/surveys/why-subscribe/status`, { headers: { Authorization: `Bearer ${token}` } })
      .then((res) => {
        if (cancelled) return;
        if (res.data.answered) { save({ ...load(), done: true }); return; }
        if (res.data.eligible) setVisible(true);
        else save({ ...load(), checkedAt: now });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [token, paying]);

  if (!visible) return null;

  const skip = () => {
    const s = load();
    save({ ...s, skippedAt: Date.now(), skips: (s.skips || 0) + 1 });
    setVisible(false);
  };

  const submit = async () => {
    if (!answer) return;
    if (answer === 'other' && !other.trim()) { setError('Tell us your reason.'); return; }
    setBusy(true);
    setError('');
    try {
      await axios.post(
        `${API_URL}/api/surveys/why-subscribe`,
        { answer, other: other.trim(), platform: platform() },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      save({ ...load(), done: true });
      setThanks(true);
    } catch (err) {
      setError(err.response?.data?.message || "Couldn't send your answer. Try again.");
    } finally {
      setBusy(false);
    }
  };

  if (thanks) {
    return (
      <div role="status" style={{ ...s.card, ...style }}>
        <p style={s.done}>🙏 Thanks! That helps us decide what to build next.</p>
        <button type="button" onClick={() => setVisible(false)} style={s.no}>Close</button>
      </div>
    );
  }

  return (
    <div role="group" aria-labelledby="why-sub-title" style={{ ...s.card, ...style }}>
      <div id="why-sub-title" style={s.title}>💎 Quick question: what made you subscribe?</div>
      <div style={s.body}>Pick the main reason. It's one question.</div>

      <div style={s.options}>
        {options.map((o) => (
          <label key={o.key} style={{ ...s.option, ...(answer === o.key ? s.optionOn : {}) }}>
            <input
              type="radio"
              name="why-subscribe"
              value={o.key}
              checked={answer === o.key}
              onChange={() => { setAnswer(o.key); setError(''); }}
              style={{ marginRight: 10, accentColor: '#7C3AED' }}
            />
            {o.label}
          </label>
        ))}
      </div>

      {answer && (
        <textarea
          value={other}
          onChange={(e) => setOther(e.target.value)}
          maxLength={500}
          rows={2}
          placeholder={answer === 'other' ? 'What was it?' : 'Anything to add? (optional)'}
          style={s.text}
        />
      )}

      {error && <div style={s.error}>{error}</div>}

      <div style={s.actions}>
        <button type="button" onClick={submit} disabled={!answer || busy} style={{ ...s.yes, ...(!answer || busy ? { opacity: 0.5 } : {}) }}>
          {busy ? 'Sending…' : 'Send'}
        </button>
        <button type="button" onClick={skip} disabled={busy} style={s.no}>Not now</button>
      </div>
    </div>
  );
}

const s = {
  card: {
    background: '#F5F3FF',
    border: '1.5px solid #DDD6FE',
    borderRadius: 14,
    padding: '14px 16px',
    margin: '0 0 16px',
    color: '#0B1220',
  },
  title: { fontSize: 16, fontWeight: 800, marginBottom: 4 },
  body: { fontSize: 14, lineHeight: 1.45, color: '#334155' },
  options: { display: 'grid', gap: 6, marginTop: 10 },
  option: {
    display: 'flex', alignItems: 'center', fontSize: 14, lineHeight: 1.35, padding: '9px 12px',
    background: '#fff', border: '1px solid #E5E7EB', borderRadius: 10, cursor: 'pointer',
  },
  optionOn: { borderColor: '#7C3AED', background: '#EDE9FE', fontWeight: 700 },
  text: {
    width: '100%', boxSizing: 'border-box', marginTop: 10, padding: '8px 10px', fontSize: 14,
    border: '1px solid #D1D5DB', borderRadius: 10, fontFamily: 'inherit', resize: 'vertical',
  },
  error: { fontSize: 13, color: '#B91C1C', marginTop: 8 },
  actions: { display: 'flex', gap: 10, marginTop: 12, flexWrap: 'wrap' },
  yes: { background: '#7C3AED', color: '#fff', border: 'none', borderRadius: 10, padding: '10px 18px', fontWeight: 800, fontSize: 14, cursor: 'pointer' },
  no: { background: 'none', color: '#475569', border: 'none', padding: '10px 6px', fontWeight: 700, fontSize: 14, cursor: 'pointer' },
  done: { margin: 0, fontSize: 14, lineHeight: 1.45, color: '#4C1D95', fontWeight: 600 },
};
