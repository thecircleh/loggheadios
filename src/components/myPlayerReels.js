// The "my player's plays" videos made on this phone, so the Highlight Reel page can show them
// again and remake them with different settings while the full video is still on the phone.
// Each entry keeps the full videos' rally markers, which the plays are placed with.

const KEY = 'lh_my_player_reels';
const MAX = 20;

export const loadReels = () => {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(list) ? list.filter((r) => r && r.id) : [];
  } catch {
    return [];
  }
};

const write = (list) => {
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX))); } catch {}
};

export const addReel = (entry) => write([entry, ...loadReels().filter((r) => r.id !== entry.id)]);

export const updateReel = (id, patch) => write(loadReels().map((r) => (r.id === id ? { ...r, ...patch } : r)));

export const removeReel = (id) => write(loadReels().filter((r) => r.id !== id));

// Full videos deleted (or found missing): every entry made from them can no longer be remade.
export const forgetVideos = (paths) => write(loadReels().map((r) => {
  const videos = (r.videos || []).filter((v) => !paths.includes(v.path));
  return videos.length === (r.videos || []).length ? r : { ...r, videos, fullDeleted: videos.length === 0 };
}));

// Whether a video file on the phone can still be opened: true, false, or null if it couldn't tell
// in time (never rejects). Only false means it's gone.
export const videoOpens = (src, timeoutMs = 6000) => new Promise((resolve) => {
  if (!src) { resolve(false); return; }
  const video = document.createElement('video');
  let done = false;
  const finish = (ok) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    video.removeAttribute('src');
    try { video.load(); } catch {}
    resolve(ok);
  };
  const timer = setTimeout(() => finish(null), timeoutMs);
  video.preload = 'metadata';
  video.muted = true;
  video.onloadedmetadata = () => finish(true);
  video.onerror = () => finish(false);
  video.src = src;
});
