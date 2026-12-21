import React, { useCallback, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Share } from '@capacitor/share';
import { ClipStitcher } from 'loggerhead-clip-stitcher';
import { MyPlayerPlays } from './MyPlayerPlays';
import { PLAY_LENGTHS } from './reelPlays';
import { loadReels, updateReel, removeReel, forgetVideos, videoOpens } from './myPlayerReels';
import { formatDuration, isAndroid, styles } from './clipStitcherShared';

// The "my player's plays" videos made after Film a Match on this phone, on the Highlight Reel
// page: watch or share them again, or make one again with different settings while its full
// video is still on the phone. onRemaking tells the page to hide everything else meanwhile.

const madeAt = (ms) => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const gallery = () => (isAndroid() ? 'your gallery' : 'Photos');

export default function MyPlayerReelList({ token, onFixTiming, onRemaking }) {
  const [reels, setReels] = useState(loadReels);
  const [watching, setWatching] = useState(null); // id of the one being watched
  const [gone, setGone] = useState({}); // id → true when the app's copy can't be played any more
  const [checking, setChecking] = useState(null); // id while its full video is being checked
  const [remaking, setRemaking] = useState(null); // { value, videos, initial }
  const [msg, setMsg] = useState('');
  const refresh = useCallback(() => setReels(loadReels()), []);

  const startRemaking = (next) => {
    setRemaking(next);
    onRemaking?.(!!next);
  };

  const remake = async (entry) => {
    setMsg('');
    setChecking(entry.id);
    const opens = await Promise.all((entry.videos || []).map((v) => videoOpens(Capacitor.convertFileSrc(v.uri))));
    setChecking(null);
    const missing = (entry.videos || []).filter((v, i) => opens[i] === false).map((v) => v.path);
    if (missing.length) forgetVideos(missing);
    refresh();
    const videos = (entry.videos || []).filter((v) => !missing.includes(v.path));
    if (!videos.length) {
      setMsg("The full video isn't on this phone any more, so that one can't be made again.");
      return;
    }
    startRemaking({
      value: { on: true, player: entry.player, types: entry.types, length: entry.length },
      initial: { earlier: entry.earlier || {}, leftOut: entry.leftOut || [] },
      videos,
    });
  };

  const save = async (entry) => {
    setMsg('');
    try {
      await ClipStitcher.saveToGallery({ path: entry.path });
      updateReel(entry.id, { saved: true });
      refresh();
    } catch (err) {
      setMsg(err?.message || "Couldn't save the video.");
    }
  };

  if (!Capacitor.isNativePlatform()) return null;

  if (remaking) {
    return (
      <>
        <button type="button" style={{ ...styles.link, marginTop: 0, marginBottom: 10 }}
          onClick={() => { startRemaking(null); refresh(); }}>
          ← Back to your saved videos
        </button>
        <MyPlayerPlays
          value={remaking.value}
          onChange={(value) => setRemaking((prev) => ({ ...prev, value }))}
          recordings={remaking.videos}
          token={token}
          cameraOpen={false}
          initial={remaking.initial}
          onSaved={refresh}
          onDeleted={(paths) => setRemaking((prev) => ({ ...prev, videos: prev.videos.filter((v) => !paths.includes(v.path)) }))}
          onFixTiming={(clips, matchId) => { startRemaking(null); refresh(); onFixTiming(clips, matchId); }}
        />
      </>
    );
  }

  if (!reels.length) return null;

  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <p style={styles.stepTitle}>⭐ My player's plays</p>
      <p style={{ ...styles.muted, marginTop: 0 }}>
        Made after Film a Match on this phone. Tap Try different settings to make one again, until its full video is deleted.
      </p>
      {reels.map((r) => (
        <div key={r.id} style={{ padding: '10px 0', marginTop: 8, borderTop: '1px solid var(--border, #e5e7eb)' }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>{r.who}: {r.plays} play{r.plays === 1 ? '' : 's'}</div>
          <p style={{ ...styles.muted, marginTop: 2 }}>
            {[r.matchName, madeAt(r.createdAt), PLAY_LENGTHS[r.length] && `${PLAY_LENGTHS[r.length].label} clips`,
              formatDuration(r.durationMs), r.saved && `in ${gallery()}`].filter(Boolean).join(' · ')}
          </p>
          {watching === r.id && (gone[r.id] ? (
            <p style={styles.muted}>
              This copy is no longer in the app.{r.saved ? ` It's still in ${gallery()}.` : ''}
            </p>
          ) : (
            <video src={Capacitor.convertFileSrc(r.uri)} controls playsInline autoPlay
              onError={() => setGone((prev) => ({ ...prev, [r.id]: true }))}
              style={{ width: '100%', borderRadius: 10, background: '#000', marginTop: 8 }} />
          ))}
          <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: 18, alignItems: 'center' }}>
            <button type="button" style={styles.link} onClick={() => setWatching(watching === r.id ? null : r.id)}>
              {watching === r.id ? 'Hide' : 'Watch'}
            </button>
            {!gone[r.id] && (
              <button type="button" style={styles.link}
                onClick={() => Share.share({ title: `${r.who}'s plays`, url: r.uri }).catch(() => {})}>
                Share
              </button>
            )}
            {!gone[r.id] && !r.saved && (
              <button type="button" style={styles.link} onClick={() => save(r)}>Save to {gallery()}</button>
            )}
            {r.fullDeleted ? (
              <span style={{ ...styles.muted, marginTop: 12 }}>Full video deleted</span>
            ) : (
              <button type="button" style={styles.link} disabled={!!checking} onClick={() => remake(r)}>
                {checking === r.id ? 'Checking…' : 'Try different settings'}
              </button>
            )}
            <button type="button" style={{ ...styles.link, color: 'var(--text-muted, #6b7280)', fontWeight: 600 }}
              onClick={() => { removeReel(r.id); if (watching === r.id) setWatching(null); refresh(); }}>
              Remove from list
            </button>
          </div>
        </div>
      ))}
      {msg && <p style={styles.warn}>{msg}</p>}
    </div>
  );
}
