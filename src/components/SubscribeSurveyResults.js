import React, { useEffect, useState } from 'react';
import axios from 'axios';
import dayjs from 'dayjs';
import { SUBSCRIBE_SURVEY_OPTIONS } from './SubscribeSurvey';

// Admin: answers to "What made you subscribe?" (SubscribeSurvey.js), most common first,
// plus the latest written-in reasons.
const LABELS = Object.fromEntries(SUBSCRIBE_SURVEY_OPTIONS.map((o) => [o.key, o.label]));

export default function SubscribeSurveyResults({ apiUrl, token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!token) return;
    axios
      .get(`${apiUrl}/api/surveys/why-subscribe/results`, { headers: { Authorization: `Bearer ${token}` } })
      .then((res) => setData(res.data))
      .catch((err) => setError(err.response?.status === 404 ? "The server doesn't have the survey route yet (deploy surveyRoutes.js)." : "Couldn't load survey answers."));
  }, [apiUrl, token]);

  return (
    <div style={{ marginBottom: 30, padding: 16, background: '#F5F3FF', border: '1px solid #DDD6FE', borderRadius: 8 }}>
      <h3 style={{ margin: '0 0 4px' }}>💎 Why people subscribe</h3>
      <div style={{ fontSize: 12, color: '#555', marginBottom: 10 }}>
        Asked on Home of paying subscribers, about 3 weeks after they start paying. One answer each.
      </div>

      {error && <div style={{ fontSize: 13, color: '#b91c1c' }}>{error}</div>}
      {!error && !data && <div style={{ fontSize: 13, color: '#555' }}>Loading…</div>}
      {data && data.total === 0 && <div style={{ fontSize: 13, color: '#555' }}>No answers yet.</div>}

      {data && data.total > 0 && (
        <>
          <div style={{ fontSize: 13, color: '#333', marginBottom: 10 }}>
            <strong>{data.total}</strong> answer{data.total === 1 ? '' : 's'}
            {Object.keys(data.byPlatform || {}).length > 0 &&
              ' · ' + Object.entries(data.byPlatform).map(([p, n]) => `${p === 'ios' ? 'iPhone' : p === 'android' ? 'Android' : p === 'web' ? 'Web' : p} ${n}`).join(' · ')}
          </div>
          <div style={{ display: 'grid', gap: 6 }}>
            {data.counts.map((c) => {
              const pct = Math.round((c.n / data.total) * 100);
              return (
                <div key={c.answer}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 13 }}>
                    <span style={{ overflowWrap: 'anywhere' }}>{LABELS[c.answer] || c.answer}</span>
                    <span style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{c.n} · {pct}%</span>
                  </div>
                  <div style={{ height: 8, background: '#EDE9FE', borderRadius: 4, overflow: 'hidden' }}>
                    <div style={{ width: `${pct}%`, height: '100%', background: '#7C3AED' }} />
                  </div>
                </div>
              );
            })}
          </div>

          {data.recent?.length > 0 && (
            <details style={{ marginTop: 12 }}>
              <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 700 }}>In their words ({data.recent.length})</summary>
              {data.recent.map((r) => (
                <div key={r._id} style={{ fontSize: 13, padding: '8px 0', borderBottom: '1px solid #E5E7EB' }}>
                  <div style={{ overflowWrap: 'anywhere' }}>"{r.other}"</div>
                  <div style={{ fontSize: 11, color: '#666', marginTop: 2 }}>
                    {LABELS[r.answer] || r.answer}
                    {r.volleyballRole && r.volleyballRole !== 'unknown' ? ` · ${r.volleyballRole}` : ''}
                    {r.platform ? ` · ${r.platform}` : ''} · {dayjs(r.createdAt).format('MMM D')}
                  </div>
                </div>
              ))}
            </details>
          )}
        </>
      )}
    </div>
  );
}
