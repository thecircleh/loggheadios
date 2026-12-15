// utils/positionReport.js — Premium position-specific stat reports (PDF and CSV).
//
// Each position is judged on different numbers, so each report leads with what a
// coach or recruiter looks for at that spot:
//   pin     (OH / OPP)  attack volume + efficiency, plus passing and defense (can they stay on the floor)
//   middle  (MB)        hitting efficiency, block production, scoring per set
//   setter  (S)         assists, distribution by target and how spread it is, serving, defense
//   backrow (L / DS)    reception volume, pass quality, digging, serving, with grade definitions
//   beach   (2v2)       every skill: serving, passing (side-out start), attacking, blocks + digs, results by opponent
//
// Built from the same PlayerMatchStat totals the Player Stats page shows.
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

export const REPORT_TYPES = {
  pin: { label: 'Outside / Opposite', short: 'Pin', title: 'Pin Hitter Report' },
  middle: { label: 'Middle Blocker', short: 'Middle', title: 'Middle Blocker Report' },
  setter: { label: 'Setter', short: 'Setter', title: 'Setter Report' },
  backrow: { label: 'Libero / DS', short: 'L/DS', title: 'Libero & Defensive Specialist Report' },
  beach: { label: 'Beach (2v2)', short: 'Beach', title: 'Beach Player Report' },
};

const POSITION_NAMES = {
  OH: 'Outside Hitter', OPP: 'Opposite', MB: 'Middle Blocker', S: 'Setter', DS: 'Defensive Specialist', L: 'Libero',
};

// The report the roster position points to (null when no position is set).
export function rosterType(player) {
  const pos = String(player?.position || '').toUpperCase();
  if (player?.isLibero || pos === 'L' || pos === 'DS') return 'backrow';
  if (pos === 'S') return 'setter';
  if (pos === 'MB') return 'middle';
  if (pos === 'OH' || pos === 'OPP') return 'pin';
  return null;
}

// Pick a report from the player's position; fall back to what their stats look like.
export function reportTypeFor(player, stats = {}, isBeach = false) {
  if (isBeach) return 'beach';
  return rosterType(player) || inferMatchRole(stats, null, null);
}

// Ids of the players the libero came in for during a match (saved with the match).
export function liberoTargetIds(match) {
  const t = match?.liberoSubTargets || {};
  return [t.allowedLiberoSubTarget, t.slot5TargetId]
    .map((v) => (v && typeof v === 'object' ? v._id : v))
    .filter(Boolean)
    .map(String);
}

// The role a player actually played in one match, read from that match.
// Players often play somewhere other than their roster spot, so in order:
//   1. flagged libero                      -> Libero / DS
//   2. the libero subbed in for them       -> Middle
//   3. high assist or set rate             -> Setter
//   4. high attack rate                    -> attacker (Middle if rostered there, else Pin)
//   5. lots of digs or passes, few swings  -> Libero / DS
export function inferMatchRole(stats = {}, player = null, match = null) {
  if (player?.isLibero) return 'backrow';
  if (player?._id && liberoTargetIds(match).includes(String(player._id))) return 'middle';

  const roster = rosterType(player);
  const sets = Math.max(n(stats.gamesPlayed), 1);
  const assists = n(stats.assists), kills = n(stats.kills), attacks = n(stats.attacks);
  const setAttempts = n(stats.sets);
  const passes = Math.max(n(stats.receptions), n(stats.receive_0) + n(stats.receive_1) + n(stats.receive_2) + n(stats.receive_3));
  const digs = n(stats.digs);

  if ((assists >= 2 * sets || setAttempts >= 4 * sets) && assists >= kills) return 'setter';
  if (attacks >= 1.5 * sets) return roster === 'middle' ? 'middle' : 'pin';
  if (digs + passes >= sets && attacks < 1.5 * sets) return 'backrow';
  if (attacks > 0) return roster === 'middle' ? 'middle' : 'pin';
  return roster || 'pin';
}

// How many of the selected matches (and sets) the player spent in each role.
export function roleSummary(player, matchIds = [], isBeach = false, matches = []) {
  const inScope = new Set(matchIds.map(String));
  const byId = new Map(matches.map((m) => [String(m._id), m]));
  const roster = rosterType(player);
  const counts = {};
  let total = 0;
  for (const ms of player?.matchStats || []) {
    if (!inScope.has(String(ms.matchId)) || !hasPlay(ms.stats)) continue;
    const role = isBeach ? 'beach' : inferMatchRole(ms.stats, player, byId.get(String(ms.matchId)));
    counts[role] = counts[role] || { matches: 0, sets: 0 };
    counts[role].matches++;
    counts[role].sets += n(ms.stats?.gamesPlayed);
    total++;
  }
  const ranked = Object.entries(counts).sort((a, b) => b[1].sets - a[1].sets || b[1].matches - a[1].matches);
  return {
    counts,
    total,
    mostPlayed: ranked[0]?.[0] || null,
    roster,
    mixed: ranked.length > 1,
  };
}

function hasPlay(st = {}) {
  return ['gamesPlayed', 'kills', 'attacks', 'assists', 'digs', 'receptions', 'serves', 'aces', 'blockSolo', 'blockAssist']
    .some((k) => n(st[k]) > 0);
}

export function positionName(player, isBeach) {
  if (isBeach) return 'Beach';
  if (player?.isLibero) return 'Libero';
  return POSITION_NAMES[String(player?.position || '').toUpperCase()] || 'Position not set';
}

// ── number helpers ────────────────────────────────────────────────────────────
const n = (v) => Number(v) || 0;
const DASH = '–';
const ratio = (a, b) => (b > 0 ? a / b : null);
const pct = (a, b) => { const r = ratio(a, b); return r == null ? DASH : `${(r * 100).toFixed(1)}%`; };
const perSet = (a, sets) => { const r = ratio(a, sets); return r == null ? DASH : r.toFixed(2); };
const avg = (v) => (v == null ? DASH : v.toFixed(2));
// Hitting percentage the volleyball way: .312, -.050
const hitPct = (k, e, ta) => {
  const r = ratio(k - e, ta);
  if (r == null) return DASH;
  const s = r.toFixed(3);
  return s.replace(/^(-?)0\./, '$1.');
};
const fmt = (v) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 10) / 10));

// ── derived numbers ───────────────────────────────────────────────────────────
export function derive(s = {}) {
  const sets = n(s.gamesPlayed);
  const k = n(s.kills), e = n(s.attackErrors), ta = n(s.attacks);

  const rec = [n(s.receive_0), n(s.receive_1), n(s.receive_2), n(s.receive_3)];
  const recGraded = rec[0] + rec[1] + rec[2] + rec[3];
  const recAvg = ratio(rec[1] + 2 * rec[2] + 3 * rec[3], recGraded);
  const receptions = Math.max(n(s.receptions), recGraded);

  const dig = [n(s.dig_0), n(s.dig_1), n(s.dig_2), n(s.dig_3)];
  const digGraded = dig[0] + dig[1] + dig[2] + dig[3];
  const digAvg = ratio(dig[1] + 2 * dig[2] + 3 * dig[3], digGraded);

  const aces = n(s.aces), se = n(s.serveErrors);
  const serves = Math.max(n(s.serves), aces + se + n(s.zeroServes));

  const bs = n(s.blockSolo), ba = n(s.blockAssist);
  const blocks = bs + 0.5 * ba;

  const zones = [
    { key: 'Outside', sets: n(s.setOutside), assists: n(s.assistOutside), errors: n(s.setOutsideErr) },
    { key: 'Middle', sets: n(s.setMiddle), assists: n(s.assistMiddle), errors: n(s.setMiddleErr) },
    { key: 'Right side', sets: n(s.setRightside), assists: n(s.assistRightside), errors: n(s.setRightsideErr) },
    { key: 'Back row', sets: n(s.setBackrow), assists: n(s.assistBackrow), errors: n(s.setBackrowErr) },
  ];
  const zoneSets = zones.reduce((t, z) => t + z.sets, 0);
  // Spread score: 100 = sets split evenly across all four targets, 0 = every ball to one target.
  let spread = null, topShare = null, topZone = null;
  if (zoneSets > 0) {
    let h = 0;
    for (const z of zones) {
      if (!z.sets) continue;
      const p = z.sets / zoneSets;
      h -= p * Math.log(p);
    }
    spread = Math.round((h / Math.log(zones.length)) * 100);
    const top = zones.reduce((a, b) => (b.sets > a.sets ? b : a));
    topShare = top.sets / zoneSets;
    topZone = top.key;
  }

  const points = k + aces + bs + 0.5 * ba;

  return {
    sets, k, e, ta, rec, recGraded, recAvg, receptions, dig, digGraded, digAvg,
    digs: n(s.digs), digErrors: n(s.digErrors), receiveErrors: n(s.receiveErrors),
    aces, se, serves, bs, ba, blocks, blockErrors: n(s.blockErrors),
    assists: n(s.assists), setAttempts: n(s.sets), setErrors: n(s.setErrors), bhes: n(s.bhes),
    zones, zoneSets, spread, topShare, topZone, points,
    shots: [
      { key: 'Swings', ta: n(s.attackHit), k: n(s.killHit), e: n(s.attackErrorHit) },
      { key: 'Tips', ta: n(s.attackTip), k: n(s.killTip), e: n(s.attackErrorTip) },
      { key: 'Rolls', ta: n(s.attackRoll), k: n(s.killRoll), e: n(s.attackErrorRoll) },
      { key: 'Dumps', ta: n(s.attackDump), k: n(s.killDump), e: n(s.attackErrorDump) },
    ],
  };
}

// ── report sections ───────────────────────────────────────────────────────────
const attacking = (d) => ({
  title: 'Attacking',
  rows: [
    ['Attack attempts', fmt(d.ta), `${perSet(d.ta, d.sets)} per set`],
    ['Kills', fmt(d.k), `${perSet(d.k, d.sets)} per set`],
    ['Attack errors', fmt(d.e), `${pct(d.e, d.ta)} of attempts`],
    ['Hitting percentage', hitPct(d.k, d.e, d.ta), '(kills - errors) / attempts'],
    ['Kill percentage', pct(d.k, d.ta), 'kills / attempts'],
  ],
});

const shotMix = (d) => {
  const used = d.shots.filter((x) => x.ta > 0);
  if (!used.length) return null;
  return {
    title: 'Shot selection',
    rows: used.map((x) => [x.key, `${fmt(x.ta)} (${pct(x.ta, d.ta)})`, `${fmt(x.k)} kills, hitting ${hitPct(x.k, x.e, x.ta)}`]),
  };
};

const serving = (d) => ({
  title: 'Serving',
  rows: [
    ['Serves', fmt(d.serves), `${perSet(d.serves, d.sets)} per set`],
    ['Aces', fmt(d.aces), `${pct(d.aces, d.serves)} of serves, ${perSet(d.aces, d.sets)} per set`],
    ['Service errors', fmt(d.se), `${pct(d.se, d.serves)} of serves`],
    ['Serves in', d.serves ? pct(d.serves - d.se, d.serves) : DASH, ''],
  ],
});

const passing = (d, detailed) => {
  const rows = [
    ['Serve receptions', fmt(d.receptions), `${perSet(d.receptions, d.sets)} per set`],
    ['Pass average (0-3)', avg(d.recAvg), `${fmt(d.recGraded)} graded passes`],
    ['Perfect passes (3)', pct(d.rec[3], d.recGraded), `${fmt(d.rec[3])} passes`],
    ['In-system passes (2 or 3)', pct(d.rec[2] + d.rec[3], d.recGraded), ''],
    ['Reception errors', fmt(d.receiveErrors), `${pct(d.receiveErrors, d.receptions)} of receptions`],
  ];
  if (detailed) {
    rows.splice(2, 0, ['Grade breakdown', `3s ${d.rec[3]} · 2s ${d.rec[2]} · 1s ${d.rec[1]} · 0s ${d.rec[0]}`, '']);
  }
  return { title: 'Serve receive', rows };
};

const defense = (d, detailed) => {
  const rows = [
    ['Digs', fmt(d.digs), `${perSet(d.digs, d.sets)} per set`],
    ['Dig quality (0-3)', avg(d.digAvg), `${fmt(d.digGraded)} graded digs`],
    ['Dig errors', fmt(d.digErrors), ''],
  ];
  if (detailed && d.digGraded) {
    rows.splice(2, 0, ['Grade breakdown', `3s ${d.dig[3]} · 2s ${d.dig[2]} · 1s ${d.dig[1]} · 0s ${d.dig[0]}`, '']);
  }
  return { title: 'Defense', rows };
};

const blocking = (d) => ({
  title: 'Blocking',
  rows: [
    ['Total blocks', fmt(d.blocks), `${perSet(d.blocks, d.sets)} per set (solo + half of assists)`],
    ['Solo blocks', fmt(d.bs), ''],
    ['Block assists', fmt(d.ba), ''],
    ['Block errors', fmt(d.blockErrors), ''],
  ],
});

const scoring = (d) => ({
  title: 'Scoring',
  rows: [
    ['Points', fmt(d.points), `${perSet(d.points, d.sets)} per set`],
    ['From kills', fmt(d.k), pct(d.k, d.points)],
    ['From blocks', fmt(d.blocks), pct(d.blocks, d.points)],
    ['From aces', fmt(d.aces), pct(d.aces, d.points)],
  ],
});

const setting = (d) => ({
  title: 'Setting',
  rows: [
    ['Assists', fmt(d.assists), `${perSet(d.assists, d.sets)} per set`],
    ['Set attempts', fmt(d.setAttempts), d.setAttempts ? `${pct(d.assists, d.setAttempts)} become assists` : ''],
    ['Setting errors', fmt(d.setErrors), ''],
    ['Ball-handling errors', fmt(d.bhes), ''],
  ],
});

const distribution = (d) => {
  if (!d.zoneSets) return null;
  return {
    title: 'Distribution (is the offense predictable?)',
    rows: [
      ...d.zones.map((z) => [z.key, `${fmt(z.sets)} sets (${pct(z.sets, d.zoneSets)})`, z.sets ? `${pct(z.assists, z.sets)} become kills` : '']),
      ['Most-used target', `${d.topZone} ${pct(d.topShare, 1)}`, ''],
      ['Spread score', `${d.spread} / 100`, '100 = evenly spread, 0 = one target'],
    ],
  };
};

const setterAttack = (d) => {
  const dump = d.shots.find((x) => x.key === 'Dumps');
  if (!d.ta) return null;
  return {
    title: 'Setter attack',
    rows: [
      ['Attacks', fmt(d.ta), `${fmt(d.k)} kills, hitting ${hitPct(d.k, d.e, d.ta)}`],
      ['Dumps', fmt(dump.ta), dump.ta ? `${fmt(dump.k)} kills` : ''],
    ],
  };
};

// Headline numbers shown big at the top of the PDF.
function highlights(type, d) {
  switch (type) {
    case 'middle':
      return [['Hitting %', hitPct(d.k, d.e, d.ta)], ['Kills / set', perSet(d.k, d.sets)], ['Blocks / set', perSet(d.blocks, d.sets)], ['Points / set', perSet(d.points, d.sets)]];
    case 'setter':
      return [['Assists / set', perSet(d.assists, d.sets)], ['Spread score', d.spread == null ? DASH : String(d.spread)], ['Aces / set', perSet(d.aces, d.sets)], ['Digs / set', perSet(d.digs, d.sets)]];
    case 'backrow':
      return [['Pass average', avg(d.recAvg)], ['Receptions / set', perSet(d.receptions, d.sets)], ['Digs / set', perSet(d.digs, d.sets)], ['Serves in', d.serves ? pct(d.serves - d.se, d.serves) : DASH]];
    case 'beach':
      return [['Hitting %', hitPct(d.k, d.e, d.ta)], ['Pass average', avg(d.recAvg)], ['Aces / set', perSet(d.aces, d.sets)], ['Digs / set', perSet(d.digs, d.sets)]];
    default:
      return [['Attempts / set', perSet(d.ta, d.sets)], ['Hitting %', hitPct(d.k, d.e, d.ta)], ['Pass average', avg(d.recAvg)], ['Digs / set', perSet(d.digs, d.sets)]];
  }
}

function sectionsFor(type, d) {
  switch (type) {
    case 'middle': return [attacking(d), blocking(d), scoring(d), shotMix(d), serving(d), defense(d)];
    case 'setter': return [setting(d), distribution(d), serving(d), defense(d), setterAttack(d), blocking(d)];
    case 'backrow': return [passing(d, true), defense(d, true), serving(d), setting(d)];
    case 'beach': return [serving(d), passing(d, true), attacking(d), shotMix(d), blocking(d), defense(d, true), setting(d)];
    default: return [attacking(d), shotMix(d), passing(d), defense(d), blocking(d), serving(d)];
  }
}

// Per-match columns, picked per position.
function matchColumns(type) {
  const base = [['Date', (m) => m.date], ['Opponent', (m) => m.opponent], ['Result', (m) => m.result], ['Sets', (m) => fmt(m.d.sets)]];
  if (type !== 'beach') base.splice(3, 0, ['Played', (m) => m.role]);
  const by = {
    pin: [['K', (m) => fmt(m.d.k)], ['E', (m) => fmt(m.d.e)], ['TA', (m) => fmt(m.d.ta)], ['Hit %', (m) => hitPct(m.d.k, m.d.e, m.d.ta)], ['Pass avg', (m) => avg(m.d.recAvg)], ['Digs', (m) => fmt(m.d.digs)]],
    middle: [['K', (m) => fmt(m.d.k)], ['E', (m) => fmt(m.d.e)], ['TA', (m) => fmt(m.d.ta)], ['Hit %', (m) => hitPct(m.d.k, m.d.e, m.d.ta)], ['Blocks', (m) => fmt(m.d.blocks)], ['Pts', (m) => fmt(m.d.points)]],
    setter: [['A', (m) => fmt(m.d.assists)], ['A / set', (m) => perSet(m.d.assists, m.d.sets)], ['Spread', (m) => (m.d.spread == null ? DASH : String(m.d.spread))], ['SA', (m) => fmt(m.d.aces)], ['Digs', (m) => fmt(m.d.digs)]],
    backrow: [['Rec', (m) => fmt(m.d.receptions)], ['Pass avg', (m) => avg(m.d.recAvg)], ['3s', (m) => pct(m.d.rec[3], m.d.recGraded)], ['Digs', (m) => fmt(m.d.digs)], ['SA', (m) => fmt(m.d.aces)], ['SE', (m) => fmt(m.d.se)]],
    beach: [['Score', (m) => m.score], ['K', (m) => fmt(m.d.k)], ['Hit %', (m) => hitPct(m.d.k, m.d.e, m.d.ta)], ['SA', (m) => fmt(m.d.aces)], ['SE', (m) => fmt(m.d.se)], ['Pass avg', (m) => avg(m.d.recAvg)], ['Digs', (m) => fmt(m.d.digs)]],
  };
  return [...base, ...(by[type] || by.pin)];
}

const DEFINITIONS = {
  passGrades: 'Pass and dig grades (0-3): 3 = perfect, the setter can run every option; 2 = good, the setter has most options; 1 = poor, only a high ball is possible; 0 = error (aced, shanked or overpassed).',
  hitting: 'Hitting percentage = (kills - attack errors) / attack attempts, written like .312. Kill percentage = kills / attempts.',
  blocks: 'Total blocks = solo blocks + half of block assists. Points = kills + aces + solo blocks + half of block assists.',
  spread: 'Spread score measures how evenly sets are shared across outside, middle, right side and back row: 100 means perfectly even, 0 means every set went to one target.',
  perSet: '"Per set" uses the sets the player was on the court for.',
  beach: 'Beach numbers are not comparable to indoor numbers: both players touch every phase of every rally.',
};

function definitionsFor(type) {
  const list = [DEFINITIONS.perSet];
  if (type !== 'setter' && type !== 'backrow') list.push(DEFINITIONS.hitting);
  if (type === 'middle' || type === 'pin' || type === 'beach') list.push(DEFINITIONS.blocks);
  if (type === 'setter') list.push(DEFINITIONS.spread);
  list.push(DEFINITIONS.passGrades);
  if (type === 'beach') list.push(DEFINITIONS.beach);
  return list;
}

// e.g. "Played Setter in 4 of 6 matches" when it differs from the roster or varies by match.
function playedAsNote(summary, type, isBeach, onlyThisRole) {
  if (isBeach || !summary.total) return '';
  const here = summary.counts[type]?.matches || 0;
  if (onlyThisRole) {
    return `Only the ${here} of ${summary.total} matches played as ${REPORT_TYPES[type].label}`;
  }
  if (!summary.mixed && summary.mostPlayed === summary.roster) return '';
  const parts = Object.entries(summary.counts)
    .sort((a, b) => b[1].matches - a[1].matches)
    .map(([role, c]) => `${REPORT_TYPES[role].label} ${c.matches}`);
  return `Played: ${parts.join(', ')} (of ${summary.total} matches)`;
}

function matchResult(match) {
  const us = match?.ourSetsWon, them = match?.opponentSetsWon;
  if (us == null || them == null || (us === 0 && them === 0)) return DASH;
  return `${us > them ? 'W' : us < them ? 'L' : 'T'} ${us}-${them}`;
}

function setScoresText(match) {
  const list = (match?.setScores || []).filter((x) => x && (x.ourScore || x.opponentScore));
  return list.length ? list.map((x) => `${n(x.ourScore)}-${n(x.opponentScore)}`).join(', ') : DASH;
}

/**
 * Builds the report data.
 * @param player   player with matchStats ([{ matchId, stats }])
 * @param type     one of REPORT_TYPES keys
 * @param matches  match docs (for opponent, date, result)
 * @param matchIds the match ids in scope (same filter as the stats page)
 */
export function buildPositionReport({ player, type, matches = [], matchIds = [], teamName = '', scopeLabel = '', isBeach = false, onlyThisRole = false }) {
  const inScope = new Set(matchIds.map(String));
  const byId = new Map(matches.map((m) => [String(m._id), m]));
  const roleOf = (ms) => (isBeach ? 'beach' : inferMatchRole(ms.stats || {}, player, byId.get(String(ms.matchId))));
  const summary = roleSummary(player, matchIds, isBeach, matches);
  const perMatch = (player.matchStats || [])
    .filter((ms) => inScope.has(String(ms.matchId)))
    .filter((ms) => !onlyThisRole || roleOf(ms) === type);

  const totals = {};
  for (const ms of perMatch) {
    for (const [key, v] of Object.entries(ms.stats || {})) totals[key] = (totals[key] || 0) + n(v);
  }
  const d = derive(totals);

  const matchRows = perMatch
    .map((ms) => {
      const m = byId.get(String(ms.matchId));
      const when = m?.timestamp ? new Date(m.timestamp) : null;
      return {
        when: when ? when.getTime() : 0,
        date: when ? when.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit' }) : DASH,
        opponent: m?.opponentName || 'Unknown',
        event: m?.eventName || '',
        result: matchResult(m),
        score: setScoresText(m),
        role: REPORT_TYPES[roleOf(ms)]?.short || '',
        d: derive(ms.stats || {}),
      };
    })
    .filter((r) => r.d.sets > 0 || r.d.k || r.d.digs || r.d.assists || r.d.receptions || r.d.serves)
    .sort((a, b) => a.when - b.when);

  const wins = matchRows.filter((r) => r.result.startsWith('W')).length;
  const losses = matchRows.filter((r) => r.result.startsWith('L')).length;

  const cols = matchColumns(type);
  return {
    type,
    title: REPORT_TYPES[type]?.title || 'Player Report',
    playerName: player.name || 'Player',
    number: player.number,
    position: positionName(player, isBeach),
    playedAs: playedAsNote(summary, type, isBeach, onlyThisRole),
    teamName,
    scopeLabel,
    matchesPlayed: matchRows.length,
    setsPlayed: d.sets,
    record: wins + losses ? `${wins}-${losses}` : '',
    highlights: highlights(type, d),
    sections: sectionsFor(type, d).filter(Boolean),
    matchTable: {
      head: cols.map((c) => c[0]),
      body: matchRows.map((r) => cols.map((c) => c[1](r))),
    },
    definitions: definitionsFor(type),
    hasData: matchRows.length > 0,
  };
}

// ── PDF ───────────────────────────────────────────────────────────────────────
const GREEN = [46, 125, 50];
const LIGHT_GREEN = [232, 245, 233];
const DARK = [55, 65, 81];

function loadLogo() {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = '/web-app-manifest-512x512.png';
  });
}

export async function positionReportPDF(report) {
  const doc = new jsPDF();
  const W = doc.internal.pageSize.getWidth();
  const logo = await loadLogo();

  if (logo) doc.addImage(logo, 'PNG', 14, 10, 18, 18);
  doc.setFont(undefined, 'bold');
  doc.setFontSize(16);
  doc.setTextColor(...GREEN);
  doc.text('LOGGERHEAD.APP', 36, 17);
  doc.setFont(undefined, 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...DARK);
  doc.text(report.title.toUpperCase(), 36, 23);
  doc.setFontSize(8);
  doc.setTextColor(120);
  doc.text(`Generated ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`, W - 14, 14, { align: 'right' });

  // Player band
  doc.setFillColor(...GREEN);
  doc.rect(0, 32, W, 22, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont(undefined, 'bold');
  doc.setFontSize(17);
  const num = report.number != null && report.number !== '' ? `#${report.number} ` : '';
  doc.text(`${num}${report.playerName}`, 14, 42);
  doc.setFont(undefined, 'normal');
  doc.setFontSize(10);
  const rosterLabel = report.position === 'Beach' ? report.position : `Roster: ${report.position}`;
  doc.text([rosterLabel, report.teamName].filter(Boolean).join('  ·  '), 14, 49);
  const scope = [
    report.scopeLabel,
    `${report.matchesPlayed} match${report.matchesPlayed === 1 ? '' : 'es'}, ${fmt(report.setsPlayed)} sets`,
    report.record ? `Record in these matches ${report.record}` : '',
  ].filter(Boolean);
  doc.setFontSize(9);
  doc.text(scope, W - 14, 42, { align: 'right' });

  // Highlight tiles
  let y = 60;
  if (report.playedAs) {
    doc.setTextColor(...DARK);
    doc.setFont(undefined, 'italic');
    doc.setFontSize(9);
    doc.text(report.playedAs, 14, y + 1);
    doc.setFont(undefined, 'normal');
    y += 6;
  }
  const gap = 4;
  const tileW = (W - 28 - gap * 3) / 4;
  report.highlights.forEach(([label, value], i) => {
    const x = 14 + i * (tileW + gap);
    doc.setFillColor(...LIGHT_GREEN);
    doc.roundedRect(x, y, tileW, 20, 2, 2, 'F');
    doc.setTextColor(...GREEN);
    doc.setFont(undefined, 'bold');
    doc.setFontSize(15);
    doc.text(String(value), x + tileW / 2, y + 10, { align: 'center' });
    doc.setFont(undefined, 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...DARK);
    doc.text(label, x + tileW / 2, y + 16, { align: 'center' });
  });
  y += 28;

  // Sections
  const pageH = doc.internal.pageSize.getHeight();
  for (const section of report.sections) {
    // Keep each section together: start a new page if it won't fit (about 7.5mm a row).
    if (y + 9 + section.rows.length * 7.5 > pageH - 14) { doc.addPage(); y = 18; }
    autoTable(doc, {
      startY: y,
      head: [[{ content: section.title, colSpan: 3 }]],
      body: section.rows,
      theme: 'grid',
      margin: { left: 14, right: 14 },
      styles: { fontSize: 9, cellPadding: 2, textColor: DARK },
      headStyles: { fillColor: GREEN, textColor: 255, fontStyle: 'bold' },
      columnStyles: { 0: { cellWidth: 55 }, 1: { cellWidth: 45, fontStyle: 'bold' }, 2: { textColor: [107, 114, 128] } },
      alternateRowStyles: { fillColor: [249, 250, 251] },
    });
    y = doc.lastAutoTable.finalY + 5;
  }

  // Match by match
  if (report.matchTable.body.length) {
    if (y > 240) { doc.addPage(); y = 18; }
    doc.setFont(undefined, 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...GREEN);
    doc.text(report.type === 'beach' ? 'Results by opponent' : 'Match by match', 14, y + 4);
    autoTable(doc, {
      startY: y + 7,
      head: [report.matchTable.head],
      body: report.matchTable.body,
      theme: 'striped',
      margin: { left: 14, right: 14 },
      styles: { fontSize: 8, cellPadding: 1.6, textColor: DARK },
      headStyles: { fillColor: GREEN, textColor: 255 },
    });
    y = doc.lastAutoTable.finalY + 6;
  }

  // Definitions
  if (y > 255) { doc.addPage(); y = 18; }
  doc.setFont(undefined, 'bold');
  doc.setFontSize(9);
  doc.setTextColor(...DARK);
  doc.text('How these numbers are defined', 14, y);
  doc.setFont(undefined, 'normal');
  doc.setFontSize(8);
  doc.setTextColor(90);
  y += 5;
  for (const line of report.definitions) {
    const wrapped = doc.splitTextToSize(line, W - 28);
    if (y + wrapped.length * 3.6 > 285) { doc.addPage(); y = 18; }
    doc.text(wrapped, 14, y);
    y += wrapped.length * 3.6 + 1.5;
  }

  // Footer on every page
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFontSize(7);
    doc.setTextColor(150);
    doc.text('Stats logged with Loggerhead · loggerhead.app', 14, 292);
    doc.text(`Page ${i} of ${pages}`, W - 14, 292, { align: 'right' });
  }
  return doc;
}

// ── CSV ───────────────────────────────────────────────────────────────────────
const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function positionReportCSV(report) {
  const lines = [];
  const row = (...cells) => lines.push(cells.map(csvCell).join(','));
  row(`Loggerhead ${report.title}`);
  row('Player', `${report.number != null && report.number !== '' ? `#${report.number} ` : ''}${report.playerName}`);
  row('Roster position', report.position);
  if (report.playedAs) row('Positions played', report.playedAs);
  row('Team', report.teamName);
  if (report.scopeLabel) row('Scope', report.scopeLabel);
  row('Matches', report.matchesPlayed);
  row('Sets', report.setsPlayed);
  lines.push('');
  for (const section of report.sections) {
    row(section.title);
    row('Stat', 'Value', 'Notes');
    section.rows.forEach((r) => row(...r));
    lines.push('');
  }
  if (report.matchTable.body.length) {
    row(report.type === 'beach' ? 'Results by opponent' : 'Match by match');
    row(...report.matchTable.head);
    report.matchTable.body.forEach((r) => row(...r));
    lines.push('');
  }
  row('Definitions');
  report.definitions.forEach((d) => row(d));
  // Byte-order mark so Excel reads the file as UTF-8 (dashes and dots show correctly).
  return '\uFEFF' + lines.join('\n');
}

export function reportFileName(report, ext) {
  const safe = (s) => String(s || '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  return `${safe(report.playerName)}_${safe(REPORT_TYPES[report.type]?.label)}_Report.${ext}`;
}
