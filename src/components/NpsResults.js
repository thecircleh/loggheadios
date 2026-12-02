import React, { useEffect, useState } from 'react';
import axios from 'axios';
import dayjs from 'dayjs';

// Admin: NPS from the in-app question (NpsPrompt.js). NPS = % promoters (9–10) − % detractors (0–6),
// using each person's latest answer in the chosen window.
const MOMENT_LABELS = {
  match_final: 'After a match',
  stream_end: 'After filming / streaming',
  game_done: 'After a Brain Break game',
  match_stats: 'Viewing match stats',
  other: 'Other',
};
const PLATFORM_LABELS = { ios: 'iPhone', android: 'Android', web: 'Web', unknown: 'Unknown' };
const WINDOWS = [[30, 'Last 30 days'], [90, 'Last 90 days'], [365, 'Last year']];

const npsColor = (n) => (n == null ? '#555' : n >= 30 ? '#15803D' : n >= 0 ? '#B45309' : '#B91C1C');
const scoreColor = (s) => (s >= 9 ? '#15803D' : s >= 7 ? '#B45309' : '#B91C1C');

function Breakdown({ title, groups, labels }) {
  const entries = Object.entries(groups || {});
  if (!entries.length) return null;
  return (
    <div style={{ flex: '1 1 200px', minWidth: 0 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: '#555', marginBottom: 4 }}>{title}</div>
      {entries.map(([k, v]) => (
        <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13, padding: '2px 0' }}>
          <span>{labels?.[k] || k}</span>
          <span style={{ whiteSpace: 'nowrap' }}>
            <strong style={{ color: npsColor(v.nps) }}>{v.nps ?? '–'}</strong>
            <span style={{ color: '#666' }}> · {v.total}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

export default function NpsResults({ apiUrl, token }) {
  const [days, setDays] = useState(90);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!token) return;
    setError('');
    axios
      .get(`${apiUrl}/api/surveys/nps/results`, { params: { days }, headers: { Authorization: `Bearer ${token}` } })
      .then((res) => setData(res.data))
      .catch((err) => setError(err.response?.status === 404 ? "The server doesn't have the NPS route yet (deploy surveyRoutes.js)." : "Couldn't load NPS."));
  }, [apiUrl, token, days]);

  const o = data?.overall;
  const maxBar = data ? Math.max(1, ...data.distribution) : 1;

  return (
    <div style={{ marginBottom: 30, padding: 16, background: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
        <h3 style={{ margin: 0 }}>📈 NPS (would recommend)</h3>
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #ccc' }}>
          {WINDOWS.map(([d, label]) => <option key={d} value={d}>{label}</option>)}
        </select>
      </div>
      <div style={{ fontSize: 12, color: '#555', marginBottom: 10 }}>
        Asked of everyone at random after a match, a stream or a game; at most once a month each.
        Score = % 9–10 minus % 0–6, using each person's latest answer.
      </div>

      {error && <div style={{ fontSize: 13, color: '#b91c1c' }}>{error}</div>}
      {!error && !data && <div style={{ fontSize: 13, color: '#555' }}>Loading…</div>}
      {data && o.total === 0 && (
        <div style={{ fontSize: 13, color: '#555' }}>No answers yet.{data.optedOut ? ` ${data.optedOut} said don't ask again.` : ''}</div>
      )}

      {data && o.total > 0 && (
        <>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
            {[
              ['NPS', o.nps, npsColor(o.nps)],
              ['Answers', o.total],
              ['Promoters (9–10)', o.promoters, '#15803D'],
              ['Passives (7–8)', o.passives, '#B45309'],
              ['Detractors (0–6)', o.detractors, '#B91C1C'],
              ["Don't ask again", data.optedOut],
            ].map(([label, n, color]) => (
              <div key={label} style={{ background: '#fff', border: '1px solid #ddd', borderRadius: 8, padding: '8px 12px', flex: '1 1 110px' }}>
                <div style={{ fontSize: 22, fontWeight: 800, color: color || '#111' }}>{n ?? 0}</div>
                <div style={{ fontSize: 12, color: '#555' }}>{label}</div>
              </div>
            ))}
          </div>

          {/* How many people gave each score */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(11, 1fr)', gap: 3, alignItems: 'end', height: 70, marginBottom: 2 }}>
            {data.distribution.map((n, i) => (
              <div key={i} title={`${n} gave ${i}`} style={{ height: `${Math.max(2, (n / maxBar) * 100)}%`, background: scoreColor(i), borderRadius: '3px 3px 0 0', opacity: n ? 1 : 0.25 }} />
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(11, 1fr)', gap: 3, fontSize: 11, color: '#555', textAlign: 'center', marginBottom: 12 }}>
            {data.distribution.map((n, i) => <div key={i}>{i}<br />{n}</div>)}
          </div>

          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 8 }}>
            <Breakdown title="Paying vs free (NPS · answers)" groups={data.byPaying} labels={{ paying: 'Paying', free: 'Free' }} />
            <Breakdown title="By device" groups={data.byPlatform} labels={PLATFORM_LABELS} />
            <Breakdown title="Asked after" groups={data.byMoment} labels={MOMENT_LABELS} />
          </div>

          {data.recent?.length > 0 && (
            <details style={{ marginTop: 8 }}>
              <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 700 }}>Comments ({data.recent.length})</summary>
              {data.recent.map((r) => (
                <div key={r._id} style={{ fontSize: 13, padding: '8px 0', borderBottom: '1px solid #DBEAFE', display: 'flex', gap: 10 }}>
                  <strong style={{ color: scoreColor(r.score), minWidth: 22, textAlign: 'right' }}>{r.score}</strong>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ overflowWrap: 'anywhere' }}>"{r.reason}"</div>
                    <div style={{ fontSize: 11, color: '#666', marginTop: 2 }}>
                      {r.paying ? 'Paying' : 'Free'}
                      {r.volleyballRole && r.volleyballRole !== 'unknown' ? ` · ${r.volleyballRole}` : ''}
                      {r.platform ? ` · ${PLATFORM_LABELS[r.platform] || r.platform}` : ''}
                      {r.moment ? ` · ${MOMENT_LABELS[r.moment] || r.moment}` : ''} · {dayjs(r.createdAt).format('MMM D')}
                    </div>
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
