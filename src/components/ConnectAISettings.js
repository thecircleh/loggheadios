import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { useAuth } from './AuthContext';
import { getApiUrl } from '../utils/getApiUrl';

// Profile › Connect your AI (Premium): the address to paste into Claude or ChatGPT, short steps,
// and the AI apps that are connected, each with Disconnect. Server: routes/mcpRoutes.js.

const API_URL = getApiUrl();

const box = { marginTop: 14 };
const muted = { color: 'var(--text-muted, #6b7280)', fontSize: 14, lineHeight: 1.5, margin: '6px 0 0' };
const addressRow = { display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' };
const address = { flex: 1, fontFamily: 'monospace', fontSize: 14, padding: '10px 12px', borderRadius: 8, background: 'rgba(0,0,0,0.05)', overflowWrap: 'anywhere' };
const smallBtn = { padding: '10px 14px', borderRadius: 8, border: 'none', background: '#2563eb', color: '#fff', fontWeight: 700, cursor: 'pointer' };
const linkBtn = { background: 'none', border: 'none', padding: 0, color: '#b91c1c', fontWeight: 700, fontSize: 13, cursor: 'pointer' };

const ALLOWED = { 'schedule:write': 'adds scheduled matches', 'spending:read': 'sees spending' };
const allowedText = (scopes = []) => {
  const extras = scopes.map((s) => ALLOWED[s]).filter(Boolean);
  return extras.length ? `Reads stats, ${extras.join(', ')}` : 'Reads stats only';
};

const when = (iso) => (iso ? new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '');

export default function ConnectAISettings() {
  const { token } = useAuth();
  const [data, setData] = useState(null); // { mcpUrl, connections }
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const headers = { Authorization: `Bearer ${token}` };

  const load = useCallback(() => {
    axios.get(`${API_URL}/api/mcp-auth/connections`, { headers: { Authorization: `Bearer ${token}` } })
      .then(({ data: d }) => { setData(d); setError(''); })
      .catch((err) => setError(err.response?.status === 404
        ? 'Connect your AI is coming soon.'
        : "Couldn't load your connections. Check your connection and try again."));
  }, [token]);
  useEffect(() => { load(); }, [load]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(data.mcpUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const disconnect = async (c) => {
    if (!window.confirm(`Disconnect ${c.name}? It won't be able to read your Loggerhead stats any more.`)) return;
    try {
      await axios.delete(`${API_URL}/api/mcp-auth/connections/${c.id}`, { headers });
      load();
    } catch {
      setError("Couldn't disconnect it. Try again.");
    }
  };

  if (error && !data) return <div className="card" style={box}><p style={{ ...muted, margin: 0 }}>{error}</p></div>;
  if (!data) return <div className="card" style={box}><p style={{ ...muted, margin: 0 }}>Loading…</p></div>;

  return (
    <>
      <div className="card" style={box}>
        <p style={{ margin: 0, fontWeight: 700 }}>Ask Claude or ChatGPT about your stats</p>
        <p style={muted}>
          Connect your own AI to Loggerhead and ask things like "Who's our best passer this season?" or "How did our
          serving change since October?" It reads your teams, matches, player stats, schedule, practices
          and attendance. On the Allow page you can also let it add scheduled matches or see spending.
        </p>
        <p style={{ ...muted, fontWeight: 700, color: 'inherit', marginTop: 14 }}>Connector address</p>
        <div style={addressRow}>
          <span style={address}>{data.mcpUrl}</span>
          <button type="button" style={smallBtn} onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
        </div>
        <p style={{ ...muted, marginTop: 14 }}>
          <strong>Claude:</strong> Settings › Connectors › Add custom connector. Paste the address, then sign in to
          Loggerhead and tap Allow.
        </p>
        <p style={muted}>
          <strong>ChatGPT</strong> (paid plans): in Settings, find connectors or apps and add a custom one with the
          address above, then sign in to Loggerhead and tap Allow.
        </p>
        <p style={muted}>It's easiest on a computer. Once it's added, it works in the Claude or ChatGPT phone app too.</p>
      </div>

      <div className="card" style={box}>
        <p style={{ margin: 0, fontWeight: 700 }}>Connected</p>
        {data.connections.length === 0 ? (
          <p style={muted}>Nothing is connected yet.</p>
        ) : data.connections.map((c) => (
          <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12 }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 600 }}>{c.name}</div>
              <div style={{ ...muted, margin: 0, fontSize: 12 }}>
                Connected {when(c.connectedAt)}{c.lastUsedAt ? ` · last used ${when(c.lastUsedAt)}` : ''}
              </div>
              <div style={{ ...muted, margin: 0, fontSize: 12 }}>{allowedText(c.scopes)}</div>
            </div>
            <button type="button" style={linkBtn} onClick={() => disconnect(c)}>Disconnect</button>
          </div>
        ))}
        {data.connections.length > 0 && (
          <p style={{ ...muted, fontSize: 12 }}>To change what an app may do, disconnect it and connect again.</p>
        )}
        {error && <p style={{ ...muted, color: '#b91c1c' }}>{error}</p>}
      </div>
    </>
  );
}
