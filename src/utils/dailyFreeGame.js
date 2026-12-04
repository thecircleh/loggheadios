// Today's free Brain Break game for one person: a random pick from their account id and local
// date. Nothing is stored, so it's the same on all of a person's devices and after a reinstall,
// and different people get different games. Never the same game two days in a row.
const EPOCH_DAY = 20700; // where the day-by-day chain starts (September 2026); don't change

// FNV-1a, then a final mix so nearby ids and dates land far apart.
const hash = (str) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
};

// Whole days since the epoch for the viewer's local calendar date.
export const localDayNumber = (d = new Date()) =>
  Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);

export function dailyGameIndex(userId, count, day = localDayNumber()) {
  const id = String(userId || '');
  let idx = hash(`${id}:${EPOCH_DAY}`) % count;
  // Each day: step 1 to count-1 places on from the day before, so it never repeats back to back.
  for (let d = EPOCH_DAY + 1; d <= day; d++) idx = (idx + 1 + (hash(`${id}:${d}`) % (count - 1))) % count;
  return idx;
}

// The signed-in account's id. The token carries it too, for when the profile hasn't loaded (offline).
export function accountId(user, token) {
  const id = user?.id || user?._id;
  if (id) return String(id);
  try {
    const p = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return String(p.id || p._id || p.userId || p.sub || '');
  } catch { return ''; }
}
