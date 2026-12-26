import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { useLocation, useNavigate, Link } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { getApiUrl } from '../utils/getApiUrl';

// The Allow page for "Connect your AI" (/connect-ai?request=...). Claude, ChatGPT or another AI app
// sends the user here from its "add connector" step; Allow sends them back to it with a one-time
// code (server: routes/mcpRoutes.js). Not signed in: Login brings them back here.

const API_URL = getApiUrl();

const styles = {
  page: { maxWidth: 460, margin: '0 auto', padding: 'max(env(safe-area-inset-top), 24px) 16px calc(90px + env(safe-area-inset-bottom))' },
  card: { background: 'var(--card-bg, #fff)', borderRadius: 16, padding: 24, boxShadow: '0 4px 20px rgba(0,0,0,0.08)' },
  h1: { fontSize: 22, margin: '0 0 6px', lineHeight: 1.3 },
  muted: { color: 'var(--text-muted, #6b7280)', fontSize: 14, lineHeight: 1.5, margin: '8px 0 0' },
  list: { margin: '16px 0', padding: 0, listStyle: 'none', fontSize: 15, lineHeight: 1.9 },
  row: { display: 'flex', gap: 10, marginTop: 18 },
  allow: { flex: 1, padding: '12px 0', fontSize: 16, fontWeight: 700, borderRadius: 10, border: 'none', background: '#2563eb', color: '#fff', cursor: 'pointer' },
  cancel: { flex: 1, padding: '12px 0', fontSize: 16, fontWeight: 600, borderRadius: 10, border: '1px solid #d1d5db', background: 'transparent', color: 'inherit', cursor: 'pointer' },
  error: { color: '#b91c1c', fontSize: 14, marginTop: 12 },
  option: { display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 0', borderTop: '1px solid rgba(0,0,0,0.08)', cursor: 'pointer' },
  optionBox: { width: 20, height: 20, marginTop: 2, flexShrink: 0 },
};

// Optional permissions; stats are always included. Keys are the server's scope names.
const OPTIONS = [
  { scope: 'schedule:write', label: 'Add scheduled matches', help: 'It can add matches to your schedule, for example from a tournament schedule you paste. It never changes or removes a match.' },
  { scope: 'spending:read', label: 'See spending', help: 'It can read what you logged in Player Investment (fees, travel, training and so on).' },
];

export default function ConnectAIPage() {
  const { token, user, loading } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const requestId = new URLSearchParams(location.search).get('request') || '';
  const [info, setInfo] = useState(null); // { clientName, premium }
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [extra, setExtra] = useState([]); // ticked OPTIONS scopes
  const toggle = (scope) => setExtra((list) => (list.includes(scope) ? list.filter((s) => s !== scope) : [...list, scope]));

  useEffect(() => {
    if (loading) return;
    if (!token) {
      navigate(`/login?next=${encodeURIComponent(`/connect-ai${location.search}`)}`, { replace: true });
      return;
    }
    if (!requestId) {
      setError('This link is missing its request. Start connecting again from your AI app.');
      return;
    }
    axios.get(`${API_URL}/api/mcp-auth/requests/${encodeURIComponent(requestId)}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(({ data }) => setInfo(data))
      .catch((err) => setError(err.response?.data?.error || "Couldn't load this request. Check your connection and try again."));
  }, [loading, token, requestId, location.search, navigate]);

  const answer = async (choice) => {
    setBusy(true);
    setError('');
    try {
      const { data } = await axios.post(
        `${API_URL}/api/mcp-auth/requests/${encodeURIComponent(requestId)}/${choice}`,
        choice === 'approve' ? { scopes: extra } : {},
        { headers: { Authorization: `Bearer ${token}` } },
      );
      window.location.href = data.redirectUrl; // back to the AI app
    } catch (err) {
      setBusy(false);
      setError(err.response?.data?.message || err.response?.data?.error || 'Something went wrong. Try again.');
    }
  };

  const name = info?.clientName || 'This AI app';

  return (
    <div style={styles.page}>
      <div style={styles.card}>
        {!info && !error && <p style={styles.muted}>Loading…</p>}
        {info && (
          <>
            <h1 style={styles.h1}>Allow {name} to read your Loggerhead stats?</h1>
            {user?.email && <p style={styles.muted}>Signed in as {user.email}</p>}
            <ul style={styles.list}>
              <li>✓ Your teams, matches and player stats</li>
              <li>✓ Your scheduled matches, practices and attendance</li>
              <li>✓ It can't change or delete anything</li>
              <li>✓ Disconnect it any time in Profile › Connect your AI</li>
            </ul>
            {info.premium && (
              <div>
                <p style={{ ...styles.muted, fontWeight: 700, color: 'inherit', margin: '0 0 4px' }}>Also allow (optional)</p>
                {OPTIONS.map((o) => (
                  <label key={o.scope} style={styles.option}>
                    <input type="checkbox" style={styles.optionBox} checked={extra.includes(o.scope)} onChange={() => toggle(o.scope)} disabled={busy} />
                    <span>
                      <strong style={{ fontSize: 15 }}>{o.label}</strong>
                      <span style={{ ...styles.muted, display: 'block', margin: '2px 0 0' }}>{o.help}</span>
                    </span>
                  </label>
                ))}
              </div>
            )}
            {info.premium ? (
              <div style={styles.row}>
                <button type="button" style={styles.cancel} disabled={busy} onClick={() => answer('deny')}>Cancel</button>
                <button type="button" style={styles.allow} disabled={busy} onClick={() => answer('approve')}>
                  {busy ? 'One moment…' : 'Allow'}
                </button>
              </div>
            ) : (
              <>
                <p style={styles.muted}>Connecting your AI is part of Loggerhead Premium.</p>
                <div style={styles.row}>
                  <button type="button" style={styles.cancel} disabled={busy} onClick={() => answer('deny')}>Cancel</button>
                  <Link to="/profile?section=subscription" style={{ ...styles.allow, textAlign: 'center', textDecoration: 'none' }}>See Premium</Link>
                </div>
              </>
            )}
          </>
        )}
        {error && <p style={styles.error}>{error}</p>}
      </div>
    </div>
  );
}
