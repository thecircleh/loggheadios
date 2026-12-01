import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from './AuthContext';
import { isPushSupported, getPushPermission, isPushEnabledHere, enablePush, savePushPrefs } from '../utils/pushNotifications';

// "Turn on notifications?" card, shown at a moment when a notification is clearly useful.
// The OS permission prompt appears only after a tap on "Turn on": iPhone shows its prompt
// once, so asking in-app first keeps a "Not now" from becoming a permanent "Don't Allow".
//
// Rules: native apps only; not when notifications are already on here or blocked in Settings;
// each kind shows at most MAX_SHOWS times, at least GAP_DAYS apart; and only one card a day
// across all kinds. Tapping "Turn on" also turns on the matching kind of notification.
const STORE_KEY = 'lh_push_prompts_v1';
const MAX_SHOWS = 2;
const GAP_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const VARIANTS = {
  dailyGame: {
    pref: 'dailyGame',
    title: "🔔 Get tomorrow's free game?",
    body: "One reminder at 9 AM when the day's free Brain Break game is ready.",
  },
  matchSummaries: {
    pref: 'matchSummaries',
    title: '🔔 Know when their match ends',
    body: "Get a notification with who won and your player's stats as soon as a match ends.",
  },
  home: {
    pref: 'matchSummaries',
    title: '🔔 Turn on notifications?',
    body: 'Match summaries for your claimed players, plus any reminders you choose. You pick what you get in Profile › Notifications.',
  },
};

const load = () => { try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { return {}; } };
const save = (s) => { try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch {} };

// Days the app was used (last 10, local dates). The Home card waits for the second day, so a
// brand-new user isn't asked before they've seen what Loggerhead does.
const localDay = () => {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};
function noteOpenDay() {
  const s = load();
  const days = Array.isArray(s.days) ? s.days : [];
  const today = localDay();
  if (!days.includes(today)) save({ ...s, days: [...days, today].slice(-10) });
}
const openDays = () => { const d = load().days; return Array.isArray(d) ? d.length : 0; };
const MIN_OPEN_DAYS = { home: 2 };

function canShow(kind, now = Date.now()) {
  const s = load();
  if (s.done) return false;
  if (openDays() < (MIN_OPEN_DAYS[kind] || 0)) return false;
  // Right after claiming a player is the best moment to ask, so it skips the one-card-a-day limit.
  if (kind !== 'matchSummaries' && s.lastAny && now - s.lastAny < DAY_MS) return false;
  const v = s[kind] || {};
  if ((v.count || 0) >= MAX_SHOWS) return false;
  if (v.last && now - v.last < GAP_DAYS * DAY_MS) return false;
  return true;
}

function recordShow(kind, now = Date.now()) {
  const s = load();
  const v = s[kind] || {};
  save({ ...s, lastAny: now, [kind]: { count: (v.count || 0) + 1, last: now } });
}

const markDone = () => save({ ...load(), done: true });

export default function PushPrompt({ kind, style }) {
  const { token } = useAuth();
  const variant = VARIANTS[kind];
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(''); // '' | 'on' | 'blocked' | error text
  const recorded = useRef(false);

  useEffect(() => {
    noteOpenDay();
    if (!variant || !token || !isPushSupported() || !canShow(kind)) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const [perm, on] = await Promise.all([getPushPermission(), isPushEnabledHere()]);
        if (cancelled) return;
        if (on || perm === 'denied') { markDone(); return; }
        if (!recorded.current) { recorded.current = true; recordShow(kind); }
        setVisible(true);
      } catch {
        /* plugin unavailable: don't show */
      }
    })();
    return () => { cancelled = true; };
  }, [kind, token, variant]);

  if (!visible) return null;

  const turnOn = async () => {
    setBusy(true);
    try {
      const state = await enablePush(token);
      if (state === 'granted') {
        markDone();
        try { await savePushPrefs(token, { [variant.pref]: true }); } catch {}
        setResult('on');
      } else if (state === 'denied') {
        markDone();
        setResult('blocked');
      } else {
        setVisible(false);
      }
    } catch (err) {
      setResult(err?.message || "Couldn't turn on notifications. Try again in Profile › Notifications.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="note" style={{ ...s.card, ...style }}>
      {result === 'on' ? (
        <p style={s.done}>✅ Notifications are on. Change what you get in Profile › Notifications.</p>
      ) : result === 'blocked' ? (
        <p style={s.done}>Notifications are blocked for Loggerhead. To turn them on, open your phone's Settings › Loggerhead › Notifications.</p>
      ) : (
        <>
          <div style={s.title}>{variant.title}</div>
          <div style={s.body}>{variant.body}</div>
          {result && <div style={s.error}>{result}</div>}
          <div style={s.actions}>
            <button type="button" onClick={turnOn} disabled={busy} style={s.yes}>
              {busy ? 'Turning on…' : 'Turn on'}
            </button>
            <button type="button" onClick={() => setVisible(false)} disabled={busy} style={s.no}>
              Not now
            </button>
          </div>
        </>
      )}
    </div>
  );
}

const s = {
  card: {
    background: '#EFF6FF',
    border: '1.5px solid #BFDBFE',
    borderRadius: 14,
    padding: '14px 16px',
    margin: '0 0 16px',
    color: '#0B1220',
  },
  title: { fontSize: 16, fontWeight: 800, marginBottom: 4 },
  body: { fontSize: 14, lineHeight: 1.45, color: '#334155' },
  error: { fontSize: 13, color: '#B91C1C', marginTop: 8 },
  actions: { display: 'flex', gap: 10, marginTop: 12, flexWrap: 'wrap' },
  yes: { background: '#2563EB', color: '#fff', border: 'none', borderRadius: 10, padding: '10px 18px', fontWeight: 800, fontSize: 14, cursor: 'pointer' },
  no: { background: 'none', color: '#475569', border: 'none', padding: '10px 6px', fontWeight: 700, fontSize: 14, cursor: 'pointer' },
  done: { margin: 0, fontSize: 14, lineHeight: 1.45, color: '#1E3A8A', fontWeight: 600 },
};
