// 本地观看记录与断点续播（只存浏览器本地，不上传、不跨设备）。
// 首页“继续观看”与详情页“已看过 / 从上次位置继续 / 播完自动下一集”都靠它。

export interface HistoryItem {
  id: number;
  name: string;
  pic: string;
  type_name: string;
  ep: number;
  updatedAt: number;
}

export interface Progress {
  t: number;
  d: number;
  updatedAt: number;
}

const HISTORY_KEY = 'hgdj-history';
const PROGRESS_KEY = 'hgdj-progress';
const MAX_HISTORY = 12;
const MAX_PROGRESS = 60;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 本地存储不可用（如隐私模式）时静默失败，不影响播放
  }
}

export function getHistory(): HistoryItem[] {
  if (typeof window === 'undefined') return [];
  const list = read<HistoryItem[]>(HISTORY_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function recordPlay(
  item: { id: number; name: string; pic: string; type_name: string },
  ep: number,
) {
  const list = getHistory().filter((h) => h.id !== item.id);
  list.unshift({
    id: item.id,
    name: item.name,
    pic: item.pic,
    type_name: item.type_name,
    ep,
    updatedAt: Date.now(),
  });
  write(HISTORY_KEY, list.slice(0, MAX_HISTORY));
}

export function removeHistory(id: number) {
  write(
    HISTORY_KEY,
    getHistory().filter((h) => h.id !== id),
  );
}

export function saveProgress(id: number, ep: number, t: number, d: number) {
  if (!d || t < 5) return;
  const map = read<Record<string, Progress>>(PROGRESS_KEY, {});
  map[`${id}:${ep}`] = { t, d, updatedAt: Date.now() };
  const keys = Object.keys(map).sort(
    (a, b) => (map[b].updatedAt || 0) - (map[a].updatedAt || 0),
  );
  for (const k of keys.slice(MAX_PROGRESS)) delete map[k];
  write(PROGRESS_KEY, map);
}

export function getProgress(id: number, ep: number): Progress | null {
  const map = read<Record<string, Progress>>(PROGRESS_KEY, {});
  return map[`${id}:${ep}`] || null;
}

export function getWatchedEps(id: number): Set<number> {
  const map = read<Record<string, Progress>>(PROGRESS_KEY, {});
  const s = new Set<number>();
  for (const k of Object.keys(map)) {
    const [i, e] = k.split(':');
    if (Number(i) === id) s.add(Number(e));
  }
  return s;
}

export function formatTime(s: number): string {
  const v = Math.max(0, Math.floor(s));
  const m = Math.floor(v / 60);
  const sec = v % 60;
  return `${m}:${sec.toString().padStart(2, '0')}`;
}
