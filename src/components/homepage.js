import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { useAuth } from './AuthContext';
import PushPrompt from './PushPrompt';
import SubscribeSurvey from './SubscribeSurvey';
import stripePrices from './stripePrices';
import { getApiUrl } from '../utils/getApiUrl';
import { isPushSupported, isPushEnabledHere, enablePush, savePushPrefs } from '../utils/pushNotifications';

// Home: the signed-in user's own volleyball, not a menu. Their team's record, a match being
// logged right now, the next scheduled match, recent results, season leaders, notifications,
// quick actions and (for free users) one-tap subscribe. Data: GET /api/matches/home.

const isNativeApp = () => !!window.Capacitor?.isNativePlatform?.();
const LIVE_WINDOW_MS = 90 * 60 * 1000; // saved in the last 90 minutes = being logged now

const MODE_LABELS = {
  statbook: 'Stat Book', Statbook: 'Stat Book', Express: 'Stat Book', Collab: 'Stat Book (together)',
  Match: 'Match Tracking', Coach: 'Match Tracking', Gameflow: 'Match Tracking',
  Classic: 'Classic', Score: 'Score Only',
};
const statsPathFor = (mode) => (['Match', 'Coach', 'Gameflow'].includes(mode) ? '/coaches-corner/stats' : '/stats');

const teamLabel = (name = '') => name.replace(/\s*\((\d{4})\)\s*$/, '');
const teamSeason = (name = '') => (name.match(/\((\d{4})\)\s*$/) || [])[1] || '';

const fmtDay = (d) => {
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date();
  const diffDays = Math.round((new Date(date.toDateString()) - new Date(today.toDateString())) / 864e5);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Tomorrow';
  if (diffDays === -1) return 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
};
const fmtTime = (d) => {
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '';
  // Scheduled matches saved with only a date land at midnight: show no time for those.
  if (date.getHours() === 0 && date.getMinutes() === 0) return '';
  return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};
const ago = (d) => {
  const mins = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  return fmtDay(d);
};

const result = (m) => {
  const us = Number(m.ourSetsWon) || 0;
  const them = Number(m.opponentSetsWon) || 0;
  if (us === them) return null;
  return us > them ? 'W' : 'L';
};

const WEB_PLANS = [
  { key: 'monthly', label: 'Monthly', price: '$4.99', note: 'Most popular', featured: true, priceId: stripePrices?.monthly },
  { key: 'annual', label: 'Annual', price: '$39.99', note: 'Best value · $0.77/week', priceId: stripePrices?.annual },
  { key: 'sixMonth', label: '6 Months', price: '$24.99', note: 'One season', priceId: stripePrices?.sixMonth },
  { key: 'weekly', label: 'Weekly', price: '$2.49', note: 'Tournament weekend', priceId: stripePrices?.weekly },
].filter((p) => p.priceId);

const APP_PLANS = [
  { key: 'monthly', label: 'Monthly', note: 'Most popular', featured: true },
  { key: 'annual', label: 'Annual', note: 'Best value' },
  { key: 'sixMonth', label: '6 Months', note: 'One season' },
  { key: 'weekly', label: 'Weekly', note: 'Tournament weekend' },
];

// A small on/off switch row for the notification settings.
const Toggle = ({ label, hint, on, busy, onChange }) => (
  <button type="button" role="switch" aria-checked={!!on} onClick={onChange} disabled={busy}
    style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%', background: 'none', border: 'none',
      padding: '9px 0', cursor: busy ? 'wait' : 'pointer', textAlign: 'left' }}>
    <span style={{ flex: 1, minWidth: 0 }}>
      <span style={{ display: 'block', fontSize: 14, fontWeight: 700, color: '#111' }}>{label}</span>
      {hint && <span style={{ display: 'block', fontSize: 12, color: '#8E8E93', marginTop: 1 }}>{hint}</span>}
    </span>
    <span aria-hidden="true" style={{ flex: '0 0 auto', width: 44, height: 26, borderRadius: 13, position: 'relative',
      background: on ? '#34C759' : '#E5E5EA', transition: 'background 0.2s', opacity: busy ? 0.6 : 1 }}>
      <span style={{ position: 'absolute', top: 2, left: on ? 20 : 2, width: 22, height: 22, borderRadius: 11,
        background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,0.25)', transition: 'left 0.2s' }} />
    </span>
  </button>
);

const HomePage = ({ matchSettings, setMatchSettings, currentMatchId, setCurrentMatchId, isMobile }) => {
  const navigate = useNavigate();
  const { user, token, hasPremium } = useAuth();
  const native = isNativeApp();
  const API_URL = getApiUrl();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showAllNotes, setShowAllNotes] = useState(false);
  const [checkoutBusy, setCheckoutBusy] = useState('');
  const [pushOn, setPushOn] = useState(null); // this device (apps only)
  const [savingPref, setSavingPref] = useState('');
  const [prefMsg, setPrefMsg] = useState('');
  const [showOlder, setShowOlder] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const res = await axios.get(`${API_URL}/api/matches/home`, { headers: { Authorization: `Bearer ${token}` } });
      setData(res.data || null);
    } catch (e) {
      // Older server or offline: the page still shows the setup card, quick actions and subscribe.
      console.warn('Home data failed:', e?.message || e);
    } finally {
      setLoading(false);
    }
  }, [API_URL, token]);

  useEffect(() => { load(); }, [load]);

  // Fresh numbers when the app comes back to the foreground.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load]);

  useEffect(() => {
    if (!isPushSupported()) return;
    isPushEnabledHere().then(setPushOn).catch(() => setPushOn(false));
  }, []);

  const prefs = data?.prefs;
  const setPrefs = (patch) => setData((prev) => prev && ({ ...prev, prefs: { ...prev.prefs, ...patch } }));

  const turnOnPush = async () => {
    setSavingPref('push'); setPrefMsg('');
    try {
      const result = await enablePush(token);
      if (result === 'granted') { setPushOn(true); setPrefMsg('Notifications are on for this phone.'); }
      else if (result === 'denied') setPrefMsg("Notifications are blocked for Loggerhead. Turn them on in your phone's Settings › Loggerhead › Notifications, then try again.");
    } catch (err) {
      setPrefMsg(err?.message || "Couldn't turn on notifications. Please try again.");
    } finally { setSavingPref(''); }
  };

  const togglePush = async (key) => {
    const next = !prefs?.push?.[key];
    setSavingPref(key); setPrefMsg('');
    setPrefs({ push: { ...prefs.push, [key]: next } });
    try {
      const saved = await savePushPrefs(token, { [key]: next });
      if (saved) setPrefs({ push: { matchSummaries: saved.matchSummaries !== false, dailyGame: !!saved.dailyGame, news: !!saved.news } });
    } catch {
      setPrefs({ push: { ...prefs.push, [key]: !next } });
      setPrefMsg("Couldn't save that setting. Please try again.");
    } finally { setSavingPref(''); }
  };

  const toggleEmail = async (key) => {
    const next = !prefs?.[key];
    const uid = user?.id || user?._id;
    setSavingPref(key); setPrefMsg('');
    setPrefs({ [key]: next });
    try {
      if (key === 'emailNews') {
        await axios.put(`${API_URL}/api/users/${uid}`, { consentToEmails: next },
          { headers: { Authorization: `Bearer ${token}` }, withCredentials: true });
      } else {
        const res = await axios.post(`${API_URL}/api/users/${uid}/match-summaries`, { enabled: next },
          { headers: { Authorization: `Bearer ${token}` }, withCredentials: true });
        setPrefs({ emailMatchSummaries: res.data?.enabled === true });
      }
    } catch {
      setPrefs({ [key]: !next });
      setPrefMsg("Couldn't save that setting. Please try again.");
    } finally { setSavingPref(''); }
  };

  // Active teams only (archived teams are kept out of user.teams and the server's list).
  const activeTeams = useMemo(() => {
    const archived = new Set(user?.archivedTeams || []);
    return (data?.teams || user?.teams || []).filter((t) => t && !archived.has(t));
  }, [data, user]);

  // Current teams: named for this club season or later ("... (2027)"), or with a match logged
  // since Aug 1 (fall school teams are named for the calendar year, "... (2026)"), or with no
  // year in the name. Older teams sit behind "Show older teams". If none are current, show all.
  const { currentTeams, olderTeams } = useMemo(() => {
    const d = new Date();
    const clubSeason = d.getMonth() >= 6 ? d.getFullYear() + 1 : d.getFullYear();
    const since = data?.seasonStart ? new Date(data.seasonStart).getTime() : 0;
    const playedThisSeason = new Set((data?.matches || [])
      .filter((m) => new Date(m.timestamp).getTime() >= since)
      .map((m) => m.teamName));
    const current = activeTeams.filter((t) => {
      const year = Number(teamSeason(t));
      return !year || year >= clubSeason || playedThisSeason.has(t);
    });
    if (!current.length) return { currentTeams: activeTeams, olderTeams: [] };
    return { currentTeams: current, olderTeams: activeTeams.filter((t) => !current.includes(t)) };
  }, [activeTeams, data]);

  const teams = showOlder ? [...currentTeams, ...olderTeams] : currentTeams;
  // A match being logged right now: still In Progress and saved in the last 12 hours. Its team
  // stays put, so the chips below only change what Home shows (same rule as Rosters & Matches).
  const loggingMatch = currentMatchId
    ? (data?.matches || []).find((m) => String(m._id) === String(currentMatchId)
      && m.status === 'In Progress'
      && Date.now() - new Date(m.updatedAt || m.timestamp).getTime() < 12 * 3600 * 1000)
    : null;
  const [viewTeam, setViewTeam] = useState(null);
  const team = activeTeams.includes(viewTeam) ? viewTeam
    : activeTeams.includes(matchSettings?.teamName) ? matchSettings.teamName : teams[0] || '';
  // Rosters & Matches follows the same team, so fill in the shared selection if there's none yet.
  useEffect(() => {
    if (team && !matchSettings?.teamName && typeof setMatchSettings === 'function') {
      setMatchSettings((prev) => ({ ...(prev || {}), teamName: team }));
    }
  }, [team, matchSettings?.teamName, setMatchSettings]);
  // An older team that's selected still shows as a chip, even with older teams hidden.
  const chipTeams = team && !teams.includes(team) ? [...teams, team] : teams;

  // Resume goes straight to the match, the same way Resume in Rosters & Matches does:
  // make it the current match (the app then loads it) and open its logging screen.
  // Someone else's match still goes to Rosters & Matches, which handles joining.
  const isMine = (m) => String(m.userId) === String(user?.id || user?._id);
  const openMatch = async (m) => {
    if (!isMine(m) || typeof setCurrentMatchId !== 'function' || String(m.mode).toLowerCase() === 'collab') {
      navigate(`/settings?open=inProcess&team=${encodeURIComponent(m.teamName)}`);
      return;
    }
    const mode = (m.mode || 'Gameflow').toLowerCase();
    if (mode === 'score') {
      navigate(`/score?resume=${m._id}`);
      return;
    }
    setCurrentMatchId(m._id);
    if (user?.id && token) {
      axios.put(`${API_URL}/api/users/${user.id}/match-id`, { currentMatchId: m._id },
        { headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
    }
    if (mode === 'statbook') navigate('/stat-book');
    else if (mode === 'gameflow' || mode === 'classic') navigate('/classic');
    else if (m.beachMode) navigate('/stat-book'); // beach has no Match Tracking
    else navigate('/match-tracking');
  };

  const pickTeam = (name) => {
    if (loggingMatch && matchSettings?.teamName && name !== matchSettings.teamName) {
      setViewTeam(name); // don't move the match being logged to another team
      return;
    }
    setViewTeam(null);
    if (typeof setMatchSettings === 'function') {
      setMatchSettings((prev) => ({ ...(prev || {}), teamName: name }));
    }
  };

  const teamMatches = useMemo(
    () => (data?.matches || []).filter((m) => m.teamName === team),
    [data, team]
  );

  const now = Date.now();
  const seasonStart = data?.seasonStart ? new Date(data.seasonStart).getTime() : 0;

  const live = teamMatches.filter((m) => m.status === 'In Progress'
    && m.updatedAt && now - new Date(m.updatedAt).getTime() < LIVE_WINDOW_MS);

  const myOpen = (data?.matches || []).filter((m) => m.status === 'In Progress'
    && String(m.userId) === String(user?.id || user?._id)
    && teams.includes(m.teamName)
    && !live.some((l) => l._id === m._id)
    && now - new Date(m.updatedAt || m.timestamp).getTime() < 7 * 864e5)[0];

  // Today's matches stay listed all day, even after their start time.
  const startOfToday = new Date(new Date().toDateString()).getTime();
  const upcoming = teamMatches
    .filter((m) => m.isScheduled && m.status !== 'Final' && m.status !== 'In Progress')
    .map((m) => ({ ...m, when: new Date(m.scheduledFor || m.timestamp).getTime() }))
    .filter((m) => m.when >= Math.min(startOfToday, now - 12 * 3600 * 1000))
    .sort((a, b) => a.when - b.when);

  const finals = teamMatches
    .filter((m) => m.status === 'Final')
    .sort((a, b) => new Date(b.finalizedAt || b.timestamp) - new Date(a.finalizedAt || a.timestamp));
  const seasonFinals = finals.filter((m) => new Date(m.finalizedAt || m.timestamp).getTime() >= seasonStart);
  const wins = seasonFinals.filter((m) => result(m) === 'W').length;
  const losses = seasonFinals.filter((m) => result(m) === 'L').length;
  const form = finals.slice(0, 5).map(result).filter(Boolean);

  const leaders = data?.leaders?.[team];
  const hasLeaders = leaders && ['kills', 'aces', 'digs', 'blocks'].some((k) => leaders[k]?.length);

  const notes = data?.notifications || [];
  const unread = notes.filter((n) => !n.readAt);
  const shownNotes = showAllNotes ? notes : notes.slice(0, 3);

  const markRead = async (id) => {
    setData((prev) => prev && ({
      ...prev,
      notifications: prev.notifications.map((n) => (n._id === id ? { ...n, readAt: new Date().toISOString() } : n)),
    }));
    try {
      await axios.patch(`${API_URL}/api/notifications/${id}/read`, {}, { headers: { Authorization: `Bearer ${token}` } });
    } catch (e) { /* already read */ }
  };

  const webCheckout = async (plan) => {
    setCheckoutBusy(plan.key);
    try {
      const res = await axios.post(
        `${API_URL}/api/billing/create-checkout-session`,
        { priceId: plan.priceId, mode: 'subscription' },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      window.location.href = res.data.url;
    } catch (err) {
      setCheckoutBusy('');
      alert(`Checkout failed: ${err.response?.data?.error || err.message}`);
    }
  };

  const quickActions = [
    { icon: '📊', label: 'Stat Book', to: '/stat-book' },
    { icon: '📈', label: 'Match Tracking', to: '/match-tracking' },
    { icon: '🏐', label: 'Classic', to: '/classic' },
    { icon: '🔢', label: 'Score Only', to: '/score' },
    { icon: '🎥', label: native ? 'Film a Match' : 'Stream a Match', to: '/camera' },
    { icon: '📉', label: 'Stats', to: '/stats' },
    { icon: '📋', label: 'Rosters & Matches', to: '/settings' },
    { icon: '🎯', label: "Coaches' Corner", to: '/coaches-corner' },
    ...(native ? [{ icon: '⭐', label: 'Highlight Reel', to: '/stitch?mode=reel' }] : []),
    { icon: '🧩', label: 'Brain Break', to: '/puzzle' },
  ];

  const s = styles(isMobile);
  const firstName = (user?.displayName || '').split(' ')[0];

  return (
    <div style={s.page}>
      {/* Header */}
      <div style={s.header}>
        {native ? (
          <Link to="/" aria-label="Loggerhead home" style={s.wordmarkPanel}
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>
            <img src="/loggerhead-wordmark.png" alt="Loggerhead.app" style={s.wordmark} />
          </Link>
        ) : (
          <Link to="/" style={{ ...s.brand, display: 'inline-block', color: '#fff', textDecoration: 'none' }}
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>Loggerhead</Link>
        )}
        <div style={s.greeting}>
          {firstName ? `Hi, ${firstName}` : 'Welcome'}{hasPremium ? <span style={s.premiumPill}>Premium</span> : null}
        </div>
      </div>

      <div style={s.body}>
        {user && <PushPrompt kind="home" />}
        {user && <SubscribeSurvey />}

        {/* Role or location missing (most sign-ups since Profile became a menu skipped them) */}
        {user && !loading && (!['parent', 'player', 'coach', 'other'].includes(user.volleyballRole) || !user.country) && (
          <button type="button" style={{ ...s.card, ...s.aboutNudge }} onClick={() => navigate('/profile?section=account&welcome=1')}>
            <strong>📍 Add your role and location</strong>
            <span style={{ color: '#334155', fontSize: 14 }}>Takes 10 seconds, and helps us show you the right teams and tips.</span>
          </button>
        )}

        {/* No team yet: the one setup step */}
        {user && activeTeams.length === 0 && !loading && (
          <div style={{ ...s.card, border: '2px solid #2563EB' }}>
            <div style={s.cardTitle}>👋 Start here</div>
            <ol style={{ margin: '6px 0 12px', paddingLeft: 20, color: '#333', lineHeight: 1.6 }}>
              <li><strong>Add your team</strong> in Profile › Teams. Over 7,000 club teams are already in Loggerhead with their rosters, so search for yours.</li>
              <li>Pick a logging mode below and stat your first match.</li>
            </ol>
            <button type="button" style={s.primaryBtn} onClick={() => navigate('/profile?section=teams')}>
              Add your team →
            </button>
          </div>
        )}

        {/* My team */}
        {team && data && (
          <div style={s.card}>
            {olderTeams.length > 0 && (
              <button type="button" style={{ ...s.linkBtn, float: 'right', marginTop: -4 }} onClick={() => setShowOlder((v) => !v)}>
                {showOlder ? 'Hide older teams' : `Show older teams (${olderTeams.length})`}
              </button>
            )}
            {chipTeams.length > 1 && (
              <div style={{ ...s.chipRow, clear: 'both' }}>
                {chipTeams.map((t) => (
                  <button key={t} type="button" onClick={() => pickTeam(t)}
                    style={{ ...s.chip, ...(t === team ? s.chipOn : {}) }}>
                    {teamLabel(t)}
                  </button>
                ))}
              </div>
            )}
            {loggingMatch && matchSettings?.teamName && team !== matchSettings.teamName && (
              <div style={{ ...s.muted, marginBottom: 8 }}>
                You're logging a match for {teamLabel(matchSettings.teamName)}. Picking a team here only changes what Home shows.
              </div>
            )}
            <div style={s.teamRow}>
              <div style={{ minWidth: 0 }}>
                <div style={s.teamName}>{teamLabel(team)}</div>
                <div style={s.muted}>{teamSeason(team) ? `${teamSeason(team)} season` : 'This season'}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={s.record}>{wins}–{losses}</div>
                <div style={s.muted}>record</div>
              </div>
            </div>
            {form.length > 0 && (
              <div style={{ display: 'flex', gap: 6, marginTop: 10, alignItems: 'center' }}>
                <span style={s.muted}>Last {form.length}:</span>
                {form.map((r, i) => (
                  <span key={i} style={{ ...s.formDot, background: r === 'W' ? '#34C759' : '#FF3B30' }}>{r}</span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Live now */}
        {live.map((m) => (
          <div key={m._id} style={{ ...s.card, ...s.liveCard }}>
            <div style={s.liveTag}><span style={s.liveDot} /> LIVE NOW</div>
            <div style={s.liveTeams}>{teamLabel(m.teamName)} vs {m.opponentName || 'Opponent'}</div>
            <div style={s.liveScore}>
              {Number(m.ourScore) || 0} – {Number(m.opponentScore) || 0}
              <span style={s.liveSets}>Set {m.currentSet || 1} · Sets {Number(m.ourSetsWon) || 0}–{Number(m.opponentSetsWon) || 0}</span>
            </div>
            <div style={s.muted}>{MODE_LABELS[m.mode] || 'Logging'} · updated {ago(m.updatedAt)}</div>
            <button type="button" style={{ ...s.primaryBtn, marginTop: 10 }} onClick={() => openMatch(m)}>
              {String(m.userId) === String(user?.id || user?._id) ? 'Resume logging →' : 'Open match →'}
            </button>
          </div>
        ))}

        {/* My unfinished match (not live) */}
        {myOpen && (
          <div style={s.card}>
            <div style={s.cardTitle}>⏸️ Pick up where you left off</div>
            <div style={s.rowText}>
              {teamLabel(myOpen.teamName)} vs {myOpen.opponentName || 'Opponent'} · Sets {Number(myOpen.ourSetsWon) || 0}–{Number(myOpen.opponentSetsWon) || 0}
            </div>
            <div style={s.muted}>{MODE_LABELS[myOpen.mode] || 'Match'} · {ago(myOpen.updatedAt || myOpen.timestamp)}</div>
            <button type="button" style={{ ...s.secondaryBtn, marginTop: 10 }} onClick={() => openMatch(myOpen)}>
              Resume →
            </button>
          </div>
        )}

        {/* Up next */}
        {team && data && (
          <div style={s.card}>
            <div style={s.cardTitle}>📅 Up next</div>
            {upcoming.length === 0 ? (
              <>
                <div style={s.muted}>No matches scheduled. Add your tournament schedule and your helpers see it too.</div>
                <button type="button" style={{ ...s.secondaryBtn, marginTop: 10 }} onClick={() => navigate(`/settings?open=schedule&team=${encodeURIComponent(team)}`)}>
                  Schedule a match →
                </button>
              </>
            ) : (
              <>
                <div style={s.rowText}>
                  <strong>vs {upcoming[0].opponentName || 'Opponent'}</strong>
                </div>
                <div style={s.muted}>
                  {[fmtDay(upcoming[0].when), fmtTime(upcoming[0].when), upcoming[0].eventName, upcoming[0].location].filter(Boolean).join(' · ')}
                </div>
                {upcoming.length > 1 && (
                  <div style={{ ...s.muted, marginTop: 4 }}>
                    Then: {upcoming.slice(1, 4).map((m) => `${m.opponentName || 'Opponent'} (${fmtDay(m.when)})`).join(', ')}
                    {upcoming.length > 4 ? ` and ${upcoming.length - 4} more` : ''}
                  </div>
                )}
                <button type="button" style={{ ...s.primaryBtn, marginTop: 10 }} onClick={() => navigate(`/settings?open=scheduled&team=${encodeURIComponent(team)}`)}>
                  Start logging →
                </button>
              </>
            )}
          </div>
        )}

        {/* Notifications: messages plus opt-in to phone and email notifications */}
        {user && data && (
          <div style={s.card}>
            <div style={s.cardTitle}>
              🔔 Notifications{unread.length > 0 && <span style={s.badge}>{unread.length}</span>}
            </div>
            {notes.length === 0 ? (
              <div style={s.muted}>You're all caught up. News from Loggerhead shows up here.</div>
            ) : shownNotes.map((n) => (
              <div key={n._id} style={{ ...s.note, ...(n.readAt ? {} : s.noteUnread) }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: n.readAt ? 600 : 800, color: '#111' }}>{n.title}</div>
                  {n.body && <div style={{ fontSize: 13, color: '#555', marginTop: 2, whiteSpace: 'pre-line' }}>{n.body}</div>}
                  <div style={{ ...s.muted, marginTop: 4 }}>{ago(n.createdAt)}</div>
                </div>
                {!n.readAt && (
                  <button type="button" style={s.linkBtn} onClick={() => markRead(n._id)}>Got it</button>
                )}
              </div>
            ))}
            {notes.length > 3 && (
              <button type="button" style={s.linkBtn} onClick={() => setShowAllNotes((v) => !v)}>
                {showAllNotes ? 'Show fewer' : `Show all ${notes.length}`}
              </button>
            )}

            {prefs && (
              <div style={s.prefBox}>
                <div style={s.prefHeading}>Get notified</div>

                {/* Phone notifications: apps only */}
                {isPushSupported() ? (
                  pushOn === false ? (
                    <div style={s.prefRow}>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: 'block', fontSize: 14, fontWeight: 700, color: '#111' }}>📱 Phone notifications</span>
                        <span style={{ display: 'block', fontSize: 12, color: '#8E8E93', marginTop: 1 }}>
                          Match results, today's Brain Break game, news and tips. You choose which.
                        </span>
                      </span>
                      <button type="button" style={s.primaryBtnSm} disabled={savingPref === 'push'} onClick={turnOnPush}>
                        {savingPref === 'push' ? 'Turning on…' : 'Turn on'}
                      </button>
                    </div>
                  ) : pushOn ? (
                    <>
                      {prefs.hasClaimedPlayer && (
                      <Toggle label="📱 Match summaries" hint={`Your claimed player's stats when their match ends${hasPremium ? '' : ' (Premium)'}.`}
                        on={prefs.push.matchSummaries} busy={savingPref === 'matchSummaries'} onChange={() => togglePush('matchSummaries')} />
                      )}
                      <Toggle label="📱 Daily Brain Break game" hint="A reminder when today's game is ready."
                        on={prefs.push.dailyGame} busy={savingPref === 'dailyGame'} onChange={() => togglePush('dailyGame')} />
                      <Toggle label="📱 News & tips" hint="New features and how to get more from Loggerhead."
                        on={prefs.push.news} busy={savingPref === 'news'} onChange={() => togglePush('news')} />
                    </>
                  ) : null
                ) : (
                  <div style={{ ...s.muted, padding: '6px 0' }}>
                    📱 Phone notifications are in the Loggerhead app for iPhone and Android.
                  </div>
                )}

                {/* Email */}
                <Toggle label="📧 News & tips by email" hint="New features and season tips. Unsubscribe anytime."
                  on={prefs.emailNews} busy={savingPref === 'emailNews'} onChange={() => toggleEmail('emailNews')} />
                {prefs.hasClaimedPlayer && (
                  <Toggle label="📧 My player's match summaries" hint={`Their stats, who won and the set scores when a match ends${hasPremium ? '' : ' (Premium)'}.`}
                    on={prefs.emailMatchSummaries} busy={savingPref === 'emailMatchSummaries'}
                    onChange={() => toggleEmail('emailMatchSummaries')} />
                )}

                {prefMsg && <div style={{ fontSize: 13, color: '#555', marginTop: 6 }}>{prefMsg}</div>}
              </div>
            )}
          </div>
        )}

        {/* Quick actions */}
        <div style={s.sectionTitle}>Quick actions</div>
        <div style={s.actions}>
          {quickActions.map((a) => (
            <button key={a.label} type="button" style={s.action} onClick={() => navigate(a.to)}>
              <span style={s.actionIcon}>{a.icon}</span>
              <span style={s.actionLabel}>{a.label}</span>
            </button>
          ))}
        </div>

        {/* Quick subscribe (free users) */}
        {user && !hasPremium && (
          <div style={{ ...s.card, ...s.subCard }}>
            <div style={{ ...s.cardTitle, color: '#fff' }}>⭐ Go Premium</div>
            <div style={{ fontSize: 14, opacity: 0.95, lineHeight: 1.5 }}>
              Unlimited Stat Book and Match Tracking matches, streaming with the live score, highlight reels,
              beach teams and Coaches' Corner. Free plan: one Stat Book and one Match Tracking match a day.
            </div>
            <div style={s.planGrid}>
              {(native ? APP_PLANS : WEB_PLANS).map((p) => (
                <button
                  key={p.key}
                  type="button"
                  disabled={!!checkoutBusy}
                  style={{ ...s.planBtn, ...(p.featured ? s.planBtnFeatured : {}) }}
                  onClick={() => (native ? navigate(`/profile?section=subscription&buy=${p.key}`) : webCheckout(p))}
                >
                  <span style={{ fontWeight: 800 }}>{p.label}{p.price ? ` · ${p.price}` : ''}</span>
                  <span style={{ fontSize: 11, opacity: 0.8 }}>{checkoutBusy === p.key ? 'Opening checkout…' : p.note}</span>
                </button>
              ))}
            </div>
            <Link to="/profile?section=subscription" style={s.subLink}>
              {native ? 'All plans, single matches and gift codes →' : 'All plans, a single match ($1.29) and gift codes →'}
            </Link>
          </div>
        )}

        {/* Recent results */}
        {finals.length > 0 && (
          <div style={s.card}>
            <div style={s.cardTitle}>🏁 Recent results</div>
            {finals.slice(0, 5).map((m) => {
              const r = result(m);
              const sets = (m.setScores || []).filter((x) => x && (x.ourScore || x.opponentScore))
                .map((x) => `${x.ourScore}-${x.opponentScore}`).join(', ');
              return (
                <button key={m._id} type="button" style={s.resultRow} onClick={() => navigate(statsPathFor(m.mode))}>
                  <span style={{ ...s.formDot, background: r === 'W' ? '#34C759' : r === 'L' ? '#FF3B30' : '#8E8E93' }}>{r || '–'}</span>
                  <span style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                    <span style={{ display: 'block', fontWeight: 700, color: '#111', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {Number(m.ourSetsWon) || 0}–{Number(m.opponentSetsWon) || 0} vs {m.opponentName || 'Opponent'}
                    </span>
                    <span style={{ ...s.muted, display: 'block' }}>
                      {[fmtDay(m.finalizedAt || m.timestamp), sets, m.eventName].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span style={{ color: '#C7C7CC', fontSize: 18 }}>›</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Season leaders */}
        {hasLeaders && (
          <div style={s.card}>
            <div style={s.cardTitle}>🏆 Season leaders</div>
            <div style={s.leaderGrid}>
              {[['kills', 'Kills'], ['aces', 'Aces'], ['digs', 'Digs'], ['blocks', 'Blocks']].map(([k, label]) => (
                leaders[k]?.length ? (
                  <div key={k} style={s.leaderBox}>
                    <div style={s.leaderLabel}>{label}</div>
                    {leaders[k].map((p, i) => (
                      <div key={p.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 6, fontSize: 13, marginTop: 3 }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: i === 0 ? 800 : 500 }}>
                          {p.number != null ? `#${p.number} ` : ''}{p.name}
                        </span>
                        <span style={{ fontWeight: 800, color: '#0A84FF' }}>{p.value}</span>
                      </div>
                    ))}
                  </div>
                ) : null
              ))}
            </div>
            <div style={{ ...s.muted, marginTop: 8 }}>From this season's finished matches.</div>
          </div>
        )}

        <div style={s.footer}>
          <a href="https://www.loggerhead.app/how-to" style={s.footerLink}>How-to &amp; FAQ</a>
          <Link to="/about" style={s.footerLink}>About</Link>
          <Link to="/privacy" style={s.footerLink}>Privacy</Link>
          <Link to="/terms" style={s.footerLink}>Terms</Link>
        </div>
      </div>
    </div>
  );
};

const styles = (isMobile) => ({
  page: {
    minHeight: '100vh',
    background: '#F2F2F7',
    paddingBottom: isMobile ? 100 : 60,
  },
  header: {
    background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
    color: '#fff',
    textAlign: 'center',
    padding: isMobile ? '16px 16px 46px' : '22px 20px 54px',
    paddingTop: `calc(${isMobile ? '16px' : '22px'} + env(safe-area-inset-top, 0px))`,
  },
  wordmarkPanel: {
    display: 'inline-block', maxWidth: '100%', background: 'rgba(255,255,255,0.95)',
    borderRadius: 12, padding: '8px 14px', boxShadow: '0 4px 12px rgba(0,0,0,0.15)', boxSizing: 'border-box',
  },
  wordmark: { display: 'block', width: isMobile ? 220 : 300, maxWidth: '100%', height: 'auto' },
  brand: { fontSize: 30, fontWeight: 900, letterSpacing: '-0.5px' },
  greeting: { marginTop: 10, fontSize: 17, fontWeight: 700, display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8 },
  premiumPill: {
    fontSize: 11, fontWeight: 800, background: 'rgba(255,255,255,0.22)', border: '1px solid rgba(255,255,255,0.5)',
    borderRadius: 999, padding: '2px 8px', textTransform: 'uppercase', letterSpacing: '0.5px',
  },
  body: { maxWidth: 720, margin: '-34px auto 0', padding: isMobile ? '0 12px' : '0 16px' },
  card: {
    background: '#fff', borderRadius: 16, padding: isMobile ? 14 : 18, marginBottom: 12,
    boxShadow: '0 2px 10px rgba(0,0,0,0.06)',
  },
  aboutNudge: {
    display: 'flex', flexDirection: 'column', gap: 2, width: '100%', textAlign: 'left', cursor: 'pointer',
    border: '2px solid #2563EB', background: '#EFF6FF', color: '#1E3A8A', font: 'inherit',
  },
  cardTitle: { fontSize: 16, fontWeight: 800, color: '#111', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 },
  muted: { fontSize: 13, color: '#8E8E93' },
  rowText: { fontSize: 16, color: '#111' },
  chipRow: { display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 8, marginBottom: 6 },
  chip: {
    flex: '0 0 auto', border: '1px solid #E5E5EA', background: '#F7F7FA', color: '#555', borderRadius: 999,
    padding: '6px 12px', fontSize: 13, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
  },
  chipOn: { background: '#EEF0FF', borderColor: '#667eea', color: '#4b4fc4' },
  teamRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  teamName: { fontSize: 20, fontWeight: 900, color: '#111', overflow: 'hidden', textOverflow: 'ellipsis' },
  record: { fontSize: 28, fontWeight: 900, color: '#111', lineHeight: 1 },
  formDot: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 24, borderRadius: 6,
    color: '#fff', fontSize: 12, fontWeight: 900, flex: '0 0 auto',
  },
  liveCard: { border: '2px solid #FF3B30' },
  liveTag: { display: 'flex', alignItems: 'center', gap: 6, color: '#FF3B30', fontWeight: 900, fontSize: 12, letterSpacing: '0.5px' },
  liveDot: { width: 8, height: 8, borderRadius: 4, background: '#FF3B30', display: 'inline-block' },
  liveTeams: { fontSize: 16, fontWeight: 800, color: '#111', marginTop: 4 },
  liveScore: { fontSize: 34, fontWeight: 900, color: '#111', display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' },
  liveSets: { fontSize: 14, fontWeight: 700, color: '#555' },
  primaryBtn: {
    background: '#2563EB', color: '#fff', border: 'none', borderRadius: 10, padding: '10px 16px',
    fontWeight: 800, fontSize: 15, cursor: 'pointer',
  },
  secondaryBtn: {
    background: '#EEF4FF', color: '#2563EB', border: '1px solid rgba(37,99,235,0.25)', borderRadius: 10,
    padding: '9px 14px', fontWeight: 800, fontSize: 14, cursor: 'pointer',
  },
  prefBox: { marginTop: 12, paddingTop: 10, borderTop: '1px solid #F0F0F3' },
  prefHeading: { fontSize: 12, fontWeight: 800, color: '#8E8E93', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 },
  prefRow: { display: 'flex', alignItems: 'center', gap: 12, padding: '9px 0' },
  primaryBtnSm: {
    flex: '0 0 auto', background: '#2563EB', color: '#fff', border: 'none', borderRadius: 999, padding: '7px 14px',
    fontWeight: 800, fontSize: 13, cursor: 'pointer',
  },
  linkBtn: { background: 'none', border: 'none', color: '#2563EB', fontWeight: 700, fontSize: 13, cursor: 'pointer', padding: '4px 0' },
  badge: { background: '#FF3B30', color: '#fff', borderRadius: 999, fontSize: 12, fontWeight: 800, padding: '1px 8px' },
  note: { display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 0', borderTop: '1px solid #F0F0F3' },
  noteUnread: { background: 'linear-gradient(90deg, rgba(37,99,235,0.06), transparent)', borderRadius: 8, padding: '10px 8px' },
  sectionTitle: { fontSize: 13, fontWeight: 800, color: '#8E8E93', textTransform: 'uppercase', letterSpacing: '0.5px', margin: '16px 4px 8px' },
  actions: {
    display: 'grid', gridTemplateColumns: isMobile ? 'repeat(3, 1fr)' : 'repeat(5, 1fr)', gap: 8, marginBottom: 12,
  },
  action: {
    background: '#fff', border: 'none', borderRadius: 14, padding: '12px 6px', cursor: 'pointer',
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, boxShadow: '0 1px 6px rgba(0,0,0,0.05)',
  },
  actionIcon: { fontSize: 24, lineHeight: 1 },
  actionLabel: { fontSize: 12, fontWeight: 700, color: '#333', textAlign: 'center', lineHeight: 1.2 },
  subCard: { background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)', color: '#fff' },
  planGrid: { display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8, marginTop: 12 },
  planBtn: {
    display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, textAlign: 'left',
    background: 'rgba(255,255,255,0.16)', color: '#fff', border: '1px solid rgba(255,255,255,0.4)',
    borderRadius: 12, padding: '10px 12px', cursor: 'pointer', fontSize: 14,
  },
  planBtnFeatured: { background: '#fff', color: '#4b2a8a', border: '1px solid #fff' },
  subLink: { display: 'inline-block', marginTop: 10, color: '#fff', fontSize: 13, fontWeight: 700 },
  resultRow: {
    display: 'flex', alignItems: 'center', gap: 10, width: '100%', background: 'none', border: 'none',
    borderTop: '1px solid #F0F0F3', padding: '10px 0', cursor: 'pointer', fontSize: 14,
  },
  leaderGrid: { display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10, marginTop: 4 },
  leaderBox: { background: '#F7F7FA', borderRadius: 12, padding: 10, minWidth: 0 },
  leaderLabel: { fontSize: 12, fontWeight: 800, color: '#8E8E93', textTransform: 'uppercase', letterSpacing: '0.5px' },
  footer: { display: 'flex', justifyContent: 'center', gap: 16, flexWrap: 'wrap', marginTop: 20, fontSize: 13 },
  footerLink: { color: '#8E8E93', textDecoration: 'none' },
});

export default HomePage;
