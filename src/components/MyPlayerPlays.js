import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Share } from '@capacitor/share';
import { ClipStitcher } from 'loggerhead-clip-stitcher';
import { GameCamera } from 'loggerhead-game-camera';
import { getApiUrl } from '../utils/getApiUrl';
import { trackFeature } from '../utils/featureUsage';
import {
  PLAY_TYPES, PLAY_LENGTHS, activeStats, findPlayerPlays, matchPlayer, matchRoster, playKey, playerLabel, reelSegments,
} from './reelPlays';
import { ReelPreview } from './HighlightReel';
import { MakingProgress, formatDuration, isAndroid, styles } from './clipStitcherShared';
import { addReel, updateReel, forgetVideos } from './myPlayerReels';

// "Keep only my player's plays" for Film a Match. The whole match is filmed as usual; afterwards
// the player's plays are found with the final Stat Book stats and saved as one video, and then
// the parent can delete the full one. Nothing is deleted until that video is safely in the
// gallery and they tap Delete themselves.

const API_URL = getApiUrl();
const SAVED_KEY = 'lh_my_player'; // { on, player: { id, name, number }, types, length } on this phone
const ALL_TYPES = PLAY_TYPES.map((t) => t.key);

export const loadMyPlayer = () => {
  const blank = { on: false, player: null, types: ALL_TYPES, length: 'normal' };
  try {
    const saved = { ...blank, ...JSON.parse(localStorage.getItem(SAVED_KEY) || '{}') };
    if (!PLAY_LENGTHS[saved.length]) saved.length = 'normal';
    if (!Array.isArray(saved.types)) saved.types = ALL_TYPES;
    return saved;
  } catch {
    return blank;
  }
};
export const saveMyPlayer = (value) => {
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(value)); } catch {}
};

const getMatch = (matchId, token) => axios.get(`${API_URL}/api/matches/${matchId}`, {
  headers: { Authorization: `Bearer ${token}` }, timeout: 30000,
}).then(({ data }) => data);

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The switch and player list, before filming.
export function MyPlayerSetup({ value, onChange, matchId, token, keepsVideo }) {
  const [players, setPlayers] = useState(null); // null until loaded
  const [state, setState] = useState('idle'); // idle | loading | error
  const { on } = value;

  const load = useCallback(async () => {
    if (!matchId) return;
    setState('loading');
    try {
      const match = await getMatch(matchId, token);
      setPlayers(matchRoster(match));
      setState('idle');
    } catch {
      setState('error');
    }
  }, [matchId, token]);

  useEffect(() => {
    setPlayers(null);
    if (on) load();
  }, [on, load]);

  const chosen = value.player && players ? matchPlayer(players, value.player) : value.player;

  return (
    <div style={{ margin: '4px 0 14px' }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontWeight: 600, cursor: 'pointer' }}>
        <input type="checkbox" checked={on} onChange={(e) => onChange({ ...value, on: e.target.checked })}
          style={{ width: 20, height: 20, flexShrink: 0 }} />
        Keep only my player's plays
      </label>
      {on && (
        <>
          <p style={{ ...styles.muted, margin: '4px 0 0' }}>
            Films the whole match, then finds your player's plays and saves them as one short video. You check it
            before the full video is deleted. The logging phone needs to be using Stat Book.
          </p>
          {!keepsVideo && (
            <p style={styles.warn}>Turn on "Save the video on this phone while streaming" above, or there's no video to find plays in.</p>
          )}
          {!matchId ? (
            <p style={styles.warn}>Connect to the logging phone (step 1) to choose your player.</p>
          ) : state === 'loading' && !players ? (
            <p style={styles.muted}>Loading players…</p>
          ) : state === 'error' ? (
            <p style={styles.warn}>
              Couldn't load the players. <button type="button" style={styles.inlineLink} onClick={load}>Try again</button>
            </p>
          ) : players && players.length === 0 ? (
            <p style={styles.warn}>
              No players are on this match yet. Set the lineup on the logging phone, then{' '}
              <button type="button" style={styles.inlineLink} onClick={load}>refresh</button>. You can also choose after filming.
            </p>
          ) : players && (
            <>
              <div style={styles.chips}>
                {players.map((p) => (
                  <button key={p.id} type="button" onClick={() => onChange({ ...value, player: p })}
                    style={{ ...styles.chip, ...(chosen?.id === p.id ? styles.chipOn : null) }}>
                    {playerLabel(p)}
                  </button>
                ))}
              </div>
              {!chosen && <p style={styles.muted}>Tap your player. You can also choose after filming.</p>}
              <button type="button" style={{ ...styles.link, fontSize: 12, marginTop: 8 }} onClick={load} disabled={state === 'loading'}>
                {state === 'loading' ? 'Refreshing…' : 'Refresh players'}
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}

// After filming: find the plays, save them as one video, then offer to delete the full video.
// Also used by the Highlight Reel page to remake a saved one: initial brings back its "Start 5s
// earlier" and left-out plays, and onSaved is told when the list of saved videos changes.
export function MyPlayerPlays({ value, onChange, recordings, token, cameraOpen, onDeleted, onFixTiming, initial, onSaved }) {
  const [match, setMatch] = useState(null);
  const [loading, setLoading] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [earlier, setEarlier] = useState(initial?.earlier || {}); // plays to start sooner, by playKey
  const [leftOut, setLeftOut] = useState(initial?.leftOut || []); // playKeys
  const [making, setMaking] = useState(false);
  const [progress, setProgress] = useState(0);
  // Finished: { path, uri, durationMs, plays, who, saved, complete, videos: the recordings it came from }
  const [reel, setReel] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [msg, setMsg] = useState('');
  const progressRef = useRef(null);
  useEffect(() => () => progressRef.current?.remove?.(), []);

  const matchId = recordings[recordings.length - 1]?.matchId;
  const paths = recordings.map((r) => r.path).join('\n');

  const load = useCallback(async () => {
    if (!matchId) return;
    setLoading(true);
    try {
      setMatch(await getMatch(matchId, token));
    } catch {
      setMsg("Couldn't get the match's stats. Check your connection and try again. Your full video is safe.");
    } finally {
      setLoading(false);
    }
  }, [matchId, token]);

  // Each time filming stops and the camera closes: get the latest stats.
  useEffect(() => {
    if (!cameraOpen && paths) load();
  }, [cameraOpen, paths, load]);

  // Filmed more since the plays were saved: look for plays again, in all of it.
  useEffect(() => {
    setReel((prev) => {
      const known = (prev?.videos || []).map((r) => r.path);
      return prev && paths && paths.split('\n').some((p) => !known.includes(p)) ? null : prev;
    });
    setConfirming(false);
  }, [paths]);

  const players = useMemo(() => matchRoster(match, match ? activeStats(match.actionLog) : []), [match]);
  const player = matchPlayer(players, value.player);
  const length = PLAY_LENGTHS[value.length];
  const { counts, plays, placed: found, clips } = useMemo(
    () => findPlayerPlays(match, recordings, player, value.types, length, isAndroid(), earlier),
    [match, recordings, player, value.types, length, earlier],
  );
  const placed = useMemo(() => found.filter((p) => !leftOut.includes(playKey(p.play))), [found, leftOut]);
  const segments = useMemo(() => reelSegments(placed, true), [placed]);
  const reelMs = segments.reduce((n, s) => n + s.endMs - s.startMs, 0);
  const preview = placed[Math.min(previewIndex, placed.length - 1)] || null;
  const who = playerLabel(player);
  const finished = match?.status === 'Final';
  const change = (patch) => {
    setPreviewIndex(0);
    onChange({ ...value, ...patch });
  };

  const save = async () => {
    setMsg('');
    setProgress(0);
    setMaking(true);
    const videos = recordings;
    try {
      progressRef.current = await ClipStitcher.addListener('progress', ({ progress: p }) => setProgress(p || 0));
      const res = await ClipStitcher.makeReel({ segments });
      const made = {
        ...res, plays: placed.length, who, videos, saved: false,
        complete: (res.durationMs || 0) >= reelMs * 0.9, // nothing cut out of it
      };
      setReel(made);
      // Remembered on this phone so the Highlight Reel page can show it and remake it later.
      addReel({
        id: res.path, createdAt: Date.now(), matchId,
        matchName: match ? `${match.teamName || ''} vs ${match.opponentName || 'Opponent'}`.trim() : '',
        who, player: value.player, types: value.types, length: value.length, earlier, leftOut,
        plays: placed.length, durationMs: res.durationMs || 0, path: res.path, uri: res.uri,
        saved: false, complete: made.complete, videos,
      });
      onSaved?.();
      trackFeature(token, 'highlight', { durationMs: res.durationMs || 0, detail: `my player, ${placed.length} plays` });
      await saveReel(made);
    } catch (err) {
      if (err?.code !== 'CANCELLED') setMsg(`${err?.message || "Couldn't make the video."} Your full video is safe.`);
    } finally {
      progressRef.current?.remove?.();
      progressRef.current = null;
      setMaking(false);
    }
  };

  const saveReel = async (made) => {
    setMsg('');
    try {
      await ClipStitcher.saveToGallery({ path: made.path });
      setReel({ ...made, saved: true });
      updateReel(made.path, { saved: true });
      onSaved?.();
    } catch (err) {
      setMsg(`${err?.message || "Couldn't save the plays."} Your full video is safe.`);
    }
  };

  const deleteFull = async () => {
    setDeleting(true);
    setMsg('');
    const gone = [];
    let error = '';
    for (const r of reel.videos) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await GameCamera.deleteRecording({ path: r.path, uri: r.uri });
        gone.push(r.path);
      } catch (err) {
        error = err?.message || 'unknown error';
      }
    }
    setDeleting(false);
    setConfirming(false);
    const left = reel.videos.filter((r) => !gone.includes(r.path));
    setReel({ ...reel, videos: left, deleted: left.length === 0 });
    if (error) setMsg(`Couldn't delete the full video (${error}). You can delete it yourself in ${isAndroid() ? 'Google Photos' : 'the Files app'}.`);
    if (gone.length) {
      forgetVideos(gone);
      onSaved?.();
      onDeleted(gone);
    }
  };

  // Back to the settings and previews, with the same choices, to make it again.
  const tryAgain = () => {
    setReel(null);
    setConfirming(false);
    setMsg('');
    load();
  };

  if (reel) {
    const full = `the full video${reel.videos.length > 1 ? 's' : ''} (${formatDuration(reel.videos.reduce((n, r) => n + (r.durationMs || 0), 0))})`;
    return (
      <div className="card" style={{ marginBottom: 14 }}>
        <p className="card-title" style={{ marginTop: 0 }}>
          {reel.saved ? '✅' : '🎬'} {reel.who}: {count(reel.plays, 'play')} {reel.saved ? 'saved' : 'ready'}
        </p>
        <video src={window.Capacitor.convertFileSrc(reel.uri)} controls playsInline
          style={{ width: '100%', borderRadius: 10, background: '#000' }} />
        <p style={styles.muted}>
          {formatDuration(reel.durationMs)}
          {reel.saved ? ` · In ${isAndroid() ? 'Google Photos, or Files › Movies › Loggerhead' : 'the Photos app, under Recents'}.` : ''}
        </p>
        <div style={styles.row}>
          {!reel.saved && (
            <button type="button" className="primary-button" style={styles.btn} onClick={() => saveReel(reel)}>Save</button>
          )}
          <button type="button" className="primary-button" style={{ ...styles.btn, background: '#2563eb' }}
            onClick={() => Share.share({ title: `${reel.who}'s plays`, url: reel.uri }).catch(() => {})}>
            Share
          </button>
        </div>
        {!reel.deleted && (
          <button type="button" className="primary-button" style={{ marginTop: 10, background: '#475569' }}
            onClick={tryAgain}>
            Try different settings
          </button>
        )}
        {!reel.deleted && (
          <p style={styles.muted}>
            Want longer clips or other plays? Tap Try different settings and save again. You can do that until you
            delete the full video, here or later in Profile › Highlight Reel. Each save adds a new copy to{' '}
            {isAndroid() ? 'your gallery' : 'Photos'}, so delete the ones you don't want there.
          </p>
        )}
        {reel.deleted ? (
          <p style={styles.muted}>The full video is deleted. Only the plays are on this phone.</p>
        ) : reel.saved && reel.complete ? (
          confirming ? (
            <div style={styles.lineUpBox}>
              <p style={{ margin: 0, fontWeight: 700 }}>Delete {full}?</p>
              <p style={styles.muted}>
                Watch the plays above first. This can't be undone, and you can't try different settings or make highlight
                reels from {reel.videos.length > 1 ? 'them' : 'it'} after this. Copies you added to Photos, and the YouTube or Facebook replay, aren't touched.
              </p>
              <div style={styles.row}>
                <button type="button" className="primary-button" style={{ ...styles.btn, background: '#b91c1c' }}
                  onClick={deleteFull} disabled={deleting}>
                  {deleting ? 'Deleting…' : 'Delete'}
                </button>
                <button type="button" className="primary-button" style={styles.btn} onClick={() => setConfirming(false)} disabled={deleting}>
                  Keep both
                </button>
              </div>
            </div>
          ) : (
            <button type="button" style={{ ...styles.link, color: '#b91c1c' }} onClick={() => setConfirming(true)}>
              Delete {full} to free up space
            </button>
          )
        ) : reel.saved ? (
          <p style={styles.warn}>This video came out shorter than expected, so check it. The full video is kept.</p>
        ) : null}
        {msg && <p style={styles.warn}>{msg}</p>}
      </div>
    );
  }

  if (!recordings.length) return null; // nothing filmed yet (or deleted)

  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <p style={styles.stepTitle}>⭐ {player ? `${who}'s plays` : "My player's plays"}</p>
      {!match ? (
        <p style={styles.muted}>{loading ? 'Getting the stats…' : 'No stats yet.'}</p>
      ) : (
        <>
          {!finished && (
            <p style={styles.warn}>
              This match isn't finished on the logging phone yet. Wait until it's final so no plays are missed.
            </p>
          )}
          {players.length > 0 && (!player || players.length > 1) && (
            <div style={styles.chips}>
              {players.map((p) => (
                <button key={p.id} type="button" disabled={making} onClick={() => change({ player: p })}
                  style={{ ...styles.chip, ...(p.id === player?.id ? styles.chipOn : null) }}>
                  {playerLabel(p)}
                </button>
              ))}
            </div>
          )}
          {!players.length ? (
            <p style={styles.muted}>No players or stats are on this match. Plays come from Stat Book. The full video is kept.</p>
          ) : !player ? (
            <p style={styles.muted}>Tap your player to find their plays.</p>
          ) : (
            <>
              <div style={styles.chips}>
                {PLAY_TYPES.filter((t) => counts[t.key]).map((t) => (
                  <button key={t.key} type="button" disabled={making}
                    onClick={() => change({ types: value.types.includes(t.key) ? value.types.filter((k) => k !== t.key) : [...value.types, t.key] })}
                    style={{ ...styles.chip, ...(value.types.includes(t.key) ? styles.chipOn : null) }}>
                    {t.label} · {counts[t.key]}
                  </button>
                ))}
              </div>
              <div style={styles.chips}>
                {Object.entries(PLAY_LENGTHS).map(([key, l]) => (
                  <button key={key} type="button" disabled={making} onClick={() => change({ length: key })}
                    style={{ ...styles.chip, ...(key === value.length ? styles.chipOn : null) }}>
                    {l.label}{key === 'rally' ? '' : ` (${(l.before + l.after) / 1000}s)`}
                  </button>
                ))}
              </div>
              <p style={{ margin: '12px 0 0', fontWeight: 700, color: placed.length ? '#166534' : '#B45309' }}>
                {placed.length
                  ? `Found ${count(placed.length, 'play')}${found.length < plays.length ? ` of ${plays.length}` : ''} (${formatDuration(reelMs)})`
                  : leftOut.length && found.length ? 'All of the plays are left out.'
                  : plays.length ? "None of their plays are in this video. The full video is kept."
                  : 'No plays of these kinds are logged for this player. The full video is kept.'}
              </p>
              {found.length > 0 && found.length < plays.length && (
                <p style={styles.muted}>The rest happened while this phone wasn't recording.</p>
              )}
              {preview && !making && (
                <div style={{ marginTop: 10 }}>
                  <ReelPreview segment={preview} />
                  <div style={{ ...styles.row, alignItems: 'center', justifyContent: 'space-between' }}>
                    <button type="button" style={styles.icon} aria-label="Previous play" disabled={previewIndex <= 0}
                      onClick={() => setPreviewIndex((i) => Math.max(0, i - 1))}>‹</button>
                    <span style={{ fontSize: 13, textAlign: 'center' }}>
                      Play {Math.min(previewIndex, placed.length - 1) + 1} of {placed.length}: {preview.play.what}
                      {preview.play.when ? ` · ${preview.play.when}` : ''}
                    </span>
                    <button type="button" style={styles.icon} aria-label="Next play" disabled={previewIndex >= placed.length - 1}
                      onClick={() => setPreviewIndex((i) => Math.min(placed.length - 1, i + 1))}>›</button>
                  </div>
                  <div style={{ textAlign: 'center' }}>
                    <button type="button" style={{ ...styles.link, marginTop: 8 }}
                      onClick={() => setEarlier((prev) => ({ ...prev, [playKey(preview.play)]: (prev[playKey(preview.play)] || 0) + 5000 }))}>
                      Start 5s earlier
                    </button>
                    <button type="button" style={{ ...styles.link, marginTop: 8, marginLeft: 20 }}
                      onClick={() => setLeftOut((prev) => [...prev, playKey(preview.play)])}>
                      Leave this out
                    </button>
                  </div>
                </div>
              )}
              {leftOut.length > 0 && !making && (
                <p style={{ ...styles.muted, textAlign: 'center' }}>
                  {leftOut.length} left out.{' '}
                  <button type="button" style={styles.inlineLink} onClick={() => setLeftOut([])}>Put back</button>
                </p>
              )}
              {making ? (
                <MakingProgress progress={progress} label="Saving the plays" />
              ) : placed.length > 0 && (
                <button type="button" className="primary-button" style={{ marginTop: 14 }} onClick={save} disabled={loading}>
                  Save {placed.length === 1 ? 'this play' : `these ${placed.length} plays`}
                </button>
              )}
              {!making && plays.length > 0 && (
                <button type="button" style={{ ...styles.link, fontSize: 12, display: 'block' }} onClick={() => onFixTiming(clips, matchId)}>
                  Wrong moments? Fix the timing in Highlight reel →
                </button>
              )}
            </>
          )}
        </>
      )}
      {!making && (
        <button type="button" style={{ ...styles.link, fontSize: 12, display: 'block' }} onClick={() => { setMsg(''); load(); }} disabled={loading}>
          {loading ? 'Checking…' : 'Check for new stats'}
        </button>
      )}
      {msg && <p style={styles.warn}>{msg}</p>}
    </div>
  );
}
