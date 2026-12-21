// Player highlight reel: turns a Stat Book match's stat log into video segments.
// Each stat is saved with the time it was tapped; videos say when they were filmed. A play
// at time T is in a clip that was recording at T, so it's cut from a few seconds before T
// (the tap comes just after the play) to a moment after.

export const PLAY_TYPES = [
  { key: 'kill', label: 'Kills', caption: 'KILL', test: (s) => s.label === 'Kill' },
  { key: 'ace', label: 'Aces', caption: 'ACE', test: (s) => s.label === 'Service Ace' },
  { key: 'block', label: 'Blocks', caption: 'BLOCK', test: (s) => s.label === 'Solo Block' || s.label === 'Block Assist' },
  { key: 'dig', label: 'Digs', caption: 'DIG', test: (s) => s.label === 'Dig' },
  { key: 'assist', label: 'Assists', caption: 'ASSIST', test: (s) => s.label === 'Assist' },
  { key: 'pass', label: 'Perfect passes', caption: 'PERFECT PASS', test: (s) => s.label === 'Reception' && s.statKeys.includes('receive_3') },
];
export const DEFAULT_TYPES = ['kill', 'ace', 'block'];

export const LENGTHS = {
  short: { label: 'Short', before: 4000, after: 1000 },
  normal: { label: 'Normal', before: 6000, after: 2000 },
  long: { label: 'Long', before: 9000, after: 3000 },
};

const toMs = (v) => (typeof v === 'number' ? v : Date.parse(v));
const typeOf = (stat) => PLAY_TYPES.find((type) => type.test(stat)) || null;

// Stats still standing after undos, in logged order.
export function activeStats(actionLog) {
  const live = [];
  for (const entry of actionLog || []) {
    if (!entry) continue;
    if (entry.type === 'stat_log' && !entry.undone && entry.meta?.playerId) {
      const t = toMs(entry.timestamp);
      if (!Number.isFinite(t)) continue;
      live.push({
        t,
        playerId: String(entry.meta.playerId),
        label: entry.meta.label || '',
        statKeys: Array.isArray(entry.meta.statKeys) ? entry.meta.statKeys : [],
        undoId: entry.undoId || null,
        // "#12 Ava → Kill": the name, in case the player isn't on the saved roster
        who: typeof entry.action === 'string' ? entry.action.split(' → ')[0].trim() : '',
      });
    } else if (entry.type === 'stat_undo') {
      const undoId = entry.meta?.undoId;
      if (undoId) {
        for (let i = live.length - 1; i >= 0; i--) if (live[i].undoId === undoId) live.splice(i, 1);
        continue;
      }
      // Older matches: the undo only names the stat, so drop the latest one with that name.
      const label = entry.meta?.originalLabel || '';
      const labels = label === 'Assist → Kill' ? ['Kill', 'Assist'] : [label];
      for (const name of labels) {
        for (let i = live.length - 1; i >= 0; i--) {
          if (live[i].label === name) {
            live.splice(i, 1);
            break;
          }
        }
      }
    }
  }
  return live;
}

// Players with at least one highlight play, most plays first.
export function reelPlayers(match, stats) {
  const roster = new Map();
  for (const p of [...(match?.courtPlayers || []), ...(match?.benchPlayers || [])]) {
    if (p && p._id && p.name && p.name !== '?') roster.set(String(p._id), p);
  }
  const players = new Map();
  for (const stat of stats) {
    if (!typeOf(stat)) continue;
    const entry = players.get(stat.playerId) || {
      id: stat.playerId,
      name: roster.get(stat.playerId)?.name || stat.who || 'Player',
      number: roster.get(stat.playerId)?.number,
      count: 0,
    };
    entry.count += 1;
    players.set(stat.playerId, entry);
  }
  return [...players.values()].sort((a, b) => b.count - a.count);
}

export const playerLabel = (player) => {
  if (!player) return '';
  const number = player.number !== undefined && player.number !== null && player.number !== '' && player.number !== '?'
    ? `#${player.number} `
    : '';
  // stat.who may already include the number ("#12 Ava")
  return player.name.startsWith('#') ? player.name : `${number}${player.name}`;
};

// Set and score when the play happened: the first rally that ended at or after it, before
// that rally's point was added. Only matches logged with rally times (3.0.1+) have this.
function scoreAt(rallies, t) {
  const rally = rallies.find((r) => r.ms >= t - 500);
  if (!rally) return null;
  const weWon = rally.won === 'our';
  return { set: rally.set, us: rally.us - (weWon ? 1 : 0), them: rally.them - (weWon ? 0 : 1) };
}

// One player's plays of the chosen kinds, in time order, with caption pieces.
export function reelPlays(match, stats, player, typeKeys) {
  const rallies = (match?.rallyLog || [])
    .map((r) => ({ ...r, ms: toMs(r.t) }))
    .filter((r) => Number.isFinite(r.ms))
    .sort((a, b) => a.ms - b.ms);
  const who = playerLabel(player);
  return stats
    .filter((s) => s.playerId === player?.id)
    .map((s) => ({ stat: s, type: typeOf(s) }))
    .filter(({ type }) => type && typeKeys.includes(type.key))
    .sort((a, b) => a.stat.t - b.stat.t)
    .map(({ stat, type }) => {
      const score = scoreAt(rallies, stat.t);
      return {
        t: stat.t,
        loggedAt: stat.loggedAt,
        room: stat.room,
        typeKey: type.key,
        what: type.caption,
        who,
        when: score ? `Set ${score.set} · ${score.us}–${score.them}` : '',
      };
    });
}

// Lined-up plays ("anchors"). When stats were logged later from the video, tap times don't
// match the video's clock. The parent finds a play in the video; the difference between that
// moment and the tap time is that play's offset. Each play uses the offset of the latest
// anchor at or before it (plays before the first anchor use the first one), so fixing a play
// after the statter paused or rewound also realigns everything after it.
// The tap comes just after the play, so the marked moment of the play counts as the tap
// time minus this much.
export const TAP_DELAY_MS = 1500;

// Two clocks a play time can map onto:
// - 'live': stats logged while filming, so a play at T is in the clip recording at T.
// - 'watched': stats logged later while watching the videos back to back (or the stitched
//   game video). Playback has no gaps between clips, so the videos form one continuous
//   timeline in filmed order, and a play maps to a position on that timeline.
export function watchTimeline(clips) {
  const ordered = [
    ...clips.filter((c) => c.createdAt && c.durationMs).sort((a, b) => a.createdAt - b.createdAt),
    ...clips.filter((c) => !c.createdAt && c.durationMs),
  ];
  let start = 0;
  return ordered.map((clip) => {
    const entry = { clip, start };
    start += clip.durationMs;
    return entry;
  });
}

// Where a clip begins on the chosen clock.
const clipBase = (clip, mode, timeline) =>
  mode === 'watched' ? timeline.find((e) => e.clip.id === clip.id)?.start ?? 0 : clip.createdAt;

export function makeAnchor(play, clip, markMs, mode = 'live', clips = []) {
  const base = clipBase(clip, mode, mode === 'watched' ? watchTimeline(clips) : []);
  return { t: play.t, offsetMs: base + markMs + TAP_DELAY_MS - play.t };
}

export function addAnchor(anchors, anchor) {
  return [...anchors.filter((a) => a.t !== anchor.t), anchor].sort((a, b) => a.t - b.t);
}

export function offsetAt(anchors, t) {
  if (!anchors.length) return 0;
  let offset = anchors[0].offsetMs;
  for (const a of anchors) {
    if (a.t <= t) offset = a.offsetMs;
    else break;
  }
  return offset;
}

// Videos filmed with "Film a Match" come with rally markers: where in the video each point
// arrived from the logging phone. Matching a marker to the same point in the match's rally
// log (by set and score) gives an exact line-up for that rally, with no clock comparison.
// A picked video is matched to its recording by length.
export function markerAnchors(rallyLog, recordings, clips) {
  const rallies = (rallyLog || [])
    .map((r) => ({ ...r, ms: toMs(r.t) }))
    .filter((r) => Number.isFinite(r.ms));
  const anchors = [];
  for (const clip of clips) {
    if (!clip.createdAt || !clip.durationMs) continue;
    const rec = (recordings || []).find((r) => Math.abs((r.durationMs || 0) - clip.durationMs) < 1500);
    if (!rec) continue;
    for (const m of rec.markers || []) {
      const rally = rallies.find((r) => r.set === m.set && r.us === m.us && r.them === m.them);
      if (rally) anchors.push({ t: rally.ms, offsetMs: clip.createdAt + m.positionMs - rally.ms });
    }
  }
  return anchors.sort((a, b) => a.t - b.t);
}

// Finds each play in the videos. offsetMs shifts play times to the video's clock (if the
// filming phone's clock differs from the logging phone's); anchors (above) come first.
export function placePlays(plays, clips, offsetMs, length, anchors = [], mode = 'live', lateMs = 3000) {
  // [{ clip, start }] on the chosen clock
  const spans = mode === 'watched'
    ? watchTimeline(clips)
    : clips.filter((c) => c.createdAt && c.durationMs).map((clip) => ({ clip, start: clip.createdAt }));
  const placed = [];
  const missed = [];
  for (const play of plays) {
    const vt = play.t + offsetAt(anchors, play.t) + offsetMs;
    // The tap can come a moment after the parent stopped filming.
    const span = spans.find((s) => vt >= s.start - 1000 && vt <= s.start + s.clip.durationMs + lateMs);
    if (!span) {
      missed.push(play);
      continue;
    }
    const clip = span.clip;
    const at = vt - span.start;
    const startMs = Math.max(0, at - length.before);
    const endMs = Math.min(clip.durationMs, at + length.after);
    if (endMs - startMs < 500) {
      missed.push(play);
      continue;
    }
    placed.push({ play, id: clip.id, startMs, endMs });
  }
  return { placed, missed };
}

// Why no plays landed in the videos: 'later' (stats logged well after filming, e.g. statted
// from the video later), 'earlier' (videos filmed after the stats), 'gaps' (plays fall
// between clips), or '' if there's nothing to judge.
export function whyNothingPlaced(plays, clips, offsetMs) {
  const timed = clips.filter((c) => c.createdAt && c.durationMs);
  if (!plays.length || !timed.length) return '';
  const firstPlay = Math.min(...plays.map((p) => p.t + offsetMs));
  const lastPlay = Math.max(...plays.map((p) => p.t + offsetMs));
  const firstFilm = Math.min(...timed.map((c) => c.createdAt));
  const lastFilm = Math.max(...timed.map((c) => c.createdAt + c.durationMs));
  const TEN_MIN = 10 * 60 * 1000;
  if (firstPlay > lastFilm + TEN_MIN) {
    return 'later';
  }
  if (lastPlay < firstFilm - TEN_MIN) return 'earlier';
  return 'gaps';
}

// Joins plays that overlap in the same clip (e.g. a dig then a kill in one rally).
export function reelSegments(placed, withCaptions) {
  const merged = [];
  for (const p of placed) {
    const prev = merged[merged.length - 1];
    if (prev && prev.id === p.id && p.startMs <= prev.endMs + 500) {
      prev.startMs = Math.min(prev.startMs, p.startMs);
      prev.endMs = Math.max(prev.endMs, p.endMs);
      if (!prev.whats.includes(p.play.what)) prev.whats.push(p.play.what);
    } else {
      merged.push({ id: p.id, startMs: p.startMs, endMs: p.endMs, whats: [p.play.what], who: p.play.who, when: p.play.when });
    }
  }
  return merged.map((s) => ({
    id: s.id,
    startMs: Math.round(s.startMs),
    endMs: Math.round(s.endMs),
    caption: withCaptions ? [s.whats.join(' + '), s.who, s.when].filter(Boolean).join(' · ') : '',
  }));
}

// ── "Keep only my player's plays" (MyPlayerPlays.js) ──────────────────────────

// Everyone on the match, in number order, plus anyone with stats who isn't on it any more.
export function matchRoster(match, stats = []) {
  const players = new Map();
  for (const p of [...(match?.courtPlayers || []), ...(match?.benchPlayers || [])]) {
    if (p && p._id && p.name && p.name !== '?') players.set(String(p._id), { id: String(p._id), name: p.name, number: p.number });
  }
  for (const s of stats) {
    if (!players.has(s.playerId) && s.who) players.set(s.playerId, { id: s.playerId, name: s.who });
  }
  const order = (p) => (Number.isFinite(parseInt(p.number, 10)) ? parseInt(p.number, 10) : 1000);
  return [...players.values()].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
}

// The remembered player on this match: the same player, or the only one with that name (a new
// season's or another team's roster gives them a new id).
export function matchPlayer(players, saved) {
  if (!saved) return null;
  const same = players.find((p) => p.id === saved.id);
  if (same) return same;
  const name = String(saved.name || '').trim().toLowerCase();
  const named = name ? players.filter((p) => p.name.trim().toLowerCase() === name) : [];
  return named.length === 1 ? named[0] : null;
}

// Stats are tapped after the play, now and then only once the rally is over. So these start well
// before the tap, but never before the point that ended the previous rally.
export const PLAY_LENGTHS = {
  short: { label: 'Short', before: 6000, after: 2000 },
  normal: { label: 'Normal', before: 12000, after: 2000 },
  rally: { label: 'Whole rally', before: 30000, after: 2000 },
};
const AFTER_RALLY_MS = 8000; // the next serve takes longer than this, so a tap this soon after a point is about the rally before it
const DEAD_BALL_MS = 3000;
const LEAST_BEFORE_MS = 6000;
const STOPPED_FILMING_MS = 15000; // logged this soon after filming stopped: still in the video

// When the play was at the latest, and how far back its rally can go.
function rallyWindow(points, t) {
  let i = points.length - 1;
  while (i >= 0 && points[i] > t) i -= 1;
  let at = t;
  if (i >= 0 && t - points[i] <= AFTER_RALLY_MS) {
    at = points[i];
    i -= 1;
  }
  return { at, room: i >= 0 ? Math.max(LEAST_BEFORE_MS, at - points[i] - DEAD_BALL_MS) : Infinity };
}

export const playKey = (play) => `${play.loggedAt}-${play.typeKey}`;

// One player's plays in the videos Film a Match just recorded. Each video carries its own rally
// markers, so nothing has to be matched up by length. earlier: { [playKey]: extra ms to go back }.
export function findPlayerPlays(match, recordings, player, typeKeys, length, android, earlier = {}) {
  const clips = recordings.map((r) => ({
    id: android ? r.uri : r.path, name: 'Game video', durationMs: r.durationMs, createdAt: r.startedAt,
  }));
  if (!match || !player) return { counts: {}, plays: [], placed: [], clips };
  const points = (match.rallyLog || []).map((r) => toMs(r.t)).filter(Number.isFinite).sort((a, b) => a - b);
  // Moved to the rally they belong to first, so the caption shows that rally's score.
  const stats = activeStats(match.actionLog).map((s) => ({ ...s, ...rallyWindow(points, s.t), loggedAt: s.t }));
  const all = reelPlays(match, stats.map((s) => ({ ...s, t: s.at })), player, PLAY_TYPES.map((t) => t.key));
  const counts = {};
  for (const p of all) counts[p.typeKey] = (counts[p.typeKey] || 0) + 1;
  const plays = all.filter((p) => typeKeys.includes(p.typeKey));
  const anchors = recordings
    .flatMap((r, i) => markerAnchors(match.rallyLog, [{ durationMs: r.durationMs, markers: r.markers }], [clips[i]]))
    .sort((a, b) => a.t - b.t);
  const placed = plays.flatMap((play) => {
    const before = Math.min(length.before, play.room) + (earlier[playKey(play)] || 0);
    return placePlays([play], clips, 0, { before, after: length.after }, anchors, 'live', STOPPED_FILMING_MS).placed;
  });
  return { counts, plays, placed, clips };
}
