import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { useLocation } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { getApiUrl } from '../utils/getApiUrl';
import { NPS_EVENT, NPS_STORE_KEY } from '../utils/nps';

// "How likely are you to recommend Loggerhead?" (0–10) for every signed-in user, iPhone,
// Android and web. Mounted once in App.js; listens for npsMoment() calls (utils/nps.js).
//
// When a key moment happens it asks only if all of these pass:
//   - a random draw (ASK_CHANCE), so it feels occasional, not tied to one action
//   - not already tried this session, and at least LOCAL_GAP_DAYS since this device last tried
//   - not on a mid-match logging screen (people are busy there)
//   - the server says yes (account 2+ weeks old, not asked in 30 days, not answered in
//     120 days, no "Don't ask me again") and marks it asked, so other devices wait too
// "Don't ask me again" is saved on the account, so it holds on every device.

const API_URL = getApiUrl();
const ASK_CHANCE = 0.35;
const LOCAL_GAP_DAYS = 3;
const SHOW_DELAY_MS = 1500;
const DAY_MS = 24 * 60 * 60 * 1000;
// Mid-match screens: if the moment fired here (e.g. a collaborator's match ended), don't interrupt.
const BUSY_PATHS = ['/stat-book', '/match-tracking', '/classic'];

const load = () => { try { return JSON.parse(localStorage.getItem(NPS_STORE_KEY)) || {}; } catch { return {}; } };
const save = (s) => { try { localStorage.setItem(NPS_STORE_KEY, JSON.stringify(s)); } catch {} };
const platform = () => {
  try {
    const p = window.Capacitor?.getPlatform?.();
    return p === 'ios' || p === 'android' ? p : 'web';
  } catch { return 'web'; }
};

const followUp = (score) =>
  score >= 9 ? 'What do you like most about Loggerhead?'
  : score >= 7 ? 'What would make it a 10?'
  : "What's the one thing we should fix or add?";

export default function NpsPrompt() {
  const { token, user } = useAuth();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [moment, setMoment] = useState('other');
  const [score, setScore] = useState(null);
  const [reason, setReason] = useState('');
  const [step, setStep] = useState('score'); // score | reason | thanks | stopped
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const triedThisSession = useRef(false);
  const pathRef = useRef(location.pathname);
  pathRef.current = location.pathname;

  useEffect(() => {
    if (!token || !user) return undefined;
    let timer = null;
    const onMoment = (e) => {
      if (triedThisSession.current || open) return;
      const s = load();
      if (s.optedOut) return;
      if (s.lastTry && Date.now() - s.lastTry < LOCAL_GAP_DAYS * DAY_MS) return;
      if (Math.random() >= ASK_CHANCE) return;
      triedThisSession.current = true;
      save({ ...s, lastTry: Date.now() });
      const m = e?.detail?.moment || 'other';
      timer = setTimeout(async () => {
        if (BUSY_PATHS.some((p) => pathRef.current.startsWith(p))) return;
        try {
          const res = await axios.post(`${API_URL}/api/surveys/nps/ask`, {}, { headers: { Authorization: `Bearer ${token}` } });
          if (res.data.optedOut) save({ ...load(), optedOut: true });
          if (!res.data.ask) return;
          setMoment(m);
          setScore(null);
          setReason('');
          setStep('score');
          setError('');
          setOpen(true);
        } catch {
          /* server unreachable or no NPS route yet: skip quietly */
        }
      }, SHOW_DELAY_MS);
    };
    window.addEventListener(NPS_EVENT, onMoment);
    return () => { window.removeEventListener(NPS_EVENT, onMoment); clearTimeout(timer); };
  }, [token, user, open]);

  if (!open) return null;

  const headers = { headers: { Authorization: `Bearer ${token}` } };
  const close = () => setOpen(false);

  // The score saves on tap, so it counts even if they close without writing a reason.
  const pickScore = async (n) => {
    setScore(n);
    setBusy(true);
    setError('');
    try {
      await axios.post(`${API_URL}/api/surveys/nps`, { score: n, moment, platform: platform() }, headers);
      setStep('reason');
    } catch (err) {
      setScore(null);
      setError(err.response?.data?.message || "Couldn't send that. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const sendReason = async () => {
    if (!reason.trim()) { setStep('thanks'); return; }
    setBusy(true);
    try {
      await axios.patch(`${API_URL}/api/surveys/nps/latest`, { reason: reason.trim() }, headers);
    } catch {
      /* the score is already saved */
    }
    setBusy(false);
    setStep('thanks');
  };

  const neverAsk = async () => {
    save({ ...load(), optedOut: true });
    setStep('stopped');
    try { await axios.post(`${API_URL}/api/surveys/nps/opt-out`, {}, headers); } catch {}
  };

  return (
    <div style={s.backdrop} onClick={(e) => { if (e.target === e.currentTarget && !busy) close(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="nps-title" style={s.sheet}>
        <button type="button" aria-label="Close" onClick={close} disabled={busy} style={s.x}>×</button>

        {step === 'score' && (
          <>
            <div id="nps-title" style={s.title}>How likely are you to recommend Loggerhead to a friend or teammate?</div>
            <div style={s.scale}>
              {Array.from({ length: 11 }, (_, n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => pickScore(n)}
                  disabled={busy}
                  aria-label={`${n} out of 10`}
                  style={{ ...s.num, ...(score === n ? s.numOn : {}) }}
                >
                  {n}
                </button>
              ))}
            </div>
            <div style={s.ends}><span>Not likely</span><span>Very likely</span></div>
            {error && <div style={s.error}>{error}</div>}
            <div style={s.footer}>
              <button type="button" onClick={close} disabled={busy} style={s.link}>Not now</button>
              <button type="button" onClick={neverAsk} disabled={busy} style={s.link}>Don't ask me again</button>
            </div>
          </>
        )}

        {step === 'reason' && (
          <>
            <div id="nps-title" style={s.title}>Thanks! {followUp(score)}</div>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={1000}
              rows={3}
              autoFocus
              placeholder="Optional"
              style={s.text}
            />
            <div style={s.actions}>
              <button type="button" onClick={sendReason} disabled={busy} style={s.yes}>
                {busy ? 'Sending…' : reason.trim() ? 'Send' : 'Done'}
              </button>
            </div>
          </>
        )}

        {step === 'thanks' && (
          <>
            <div id="nps-title" style={s.title}>🙏 Thank you!</div>
            <p style={s.body}>Every answer is read, and it shapes what we build next.</p>
            <div style={s.actions}><button type="button" onClick={close} style={s.yes}>Close</button></div>
          </>
        )}

        {step === 'stopped' && (
          <>
            <div id="nps-title" style={s.title}>Got it, we won't ask again.</div>
            <div style={s.actions}><button type="button" onClick={close} style={s.yes}>Close</button></div>
          </>
        )}
      </div>
    </div>
  );
}

const s = {
  backdrop: {
    position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(15,23,42,0.45)',
    display: 'flex', alignItems: 'flex-end', justifyContent: 'center',
  },
  sheet: {
    position: 'relative', width: '100%', maxWidth: 520, boxSizing: 'border-box',
    background: '#fff', color: '#0B1220', borderRadius: '18px 18px 0 0',
    padding: '20px 16px calc(20px + env(safe-area-inset-bottom))',
    boxShadow: '0 -8px 30px rgba(0,0,0,0.18)',
  },
  x: {
    position: 'absolute', top: 6, right: 8, width: 36, height: 36, border: 'none', background: 'none',
    fontSize: 24, lineHeight: 1, color: '#64748B', cursor: 'pointer',
  },
  title: { fontSize: 17, fontWeight: 800, lineHeight: 1.35, margin: '0 32px 14px 0' },
  body: { fontSize: 14, lineHeight: 1.45, color: '#334155', margin: '0 0 4px' },
  scale: { display: 'grid', gridTemplateColumns: 'repeat(11, 1fr)', gap: 4 },
  num: {
    minWidth: 0, height: 40, padding: 0, border: '1.5px solid #CBD5E1', borderRadius: 8, background: '#F8FAFC',
    fontSize: 15, fontWeight: 800, color: '#0B1220', cursor: 'pointer',
  },
  numOn: { background: '#2563EB', borderColor: '#2563EB', color: '#fff' },
  ends: { display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#64748B', marginTop: 6 },
  error: { fontSize: 13, color: '#B91C1C', marginTop: 10 },
  footer: { display: 'flex', justifyContent: 'space-between', gap: 10, marginTop: 16, flexWrap: 'wrap' },
  link: { background: 'none', border: 'none', padding: '8px 0', color: '#475569', fontWeight: 700, fontSize: 14, cursor: 'pointer' },
  text: {
    width: '100%', boxSizing: 'border-box', padding: '10px 12px', fontSize: 15,
    border: '1px solid #D1D5DB', borderRadius: 10, fontFamily: 'inherit', resize: 'vertical',
  },
  actions: { display: 'flex', justifyContent: 'flex-end', marginTop: 12 },
  yes: { background: '#2563EB', color: '#fff', border: 'none', borderRadius: 10, padding: '10px 20px', fontWeight: 800, fontSize: 15, cursor: 'pointer' },
};
