export interface DramaItem {
  id: number;
  name: string;
  pic: string;
  remark: string;
  type_id: number;
  episodes: number;
  type_name: string;
  detail?: DramaDetail;
}

export interface DramaDetail {
  synopsis: string;
  year: string;
  area: string;
  class: string;
  actor: string;
  director: string;
  episode_count: number;
  episode_names: string[];
}

export const SITE_ORIGIN = 'https://www.hgdj.bot';

/** 分类展示顺序，与原站前端一致：黄果原创、短剧、漫剧、专题 */
export const TYPE_ORDER = ['黄果原创', '短剧', '漫剧', '专题'];

export function coverUrl(pic: string): string {
  if (!pic) return '';
  if (pic.startsWith('http')) return pic;
  return SITE_ORIGIN + pic;
}

/**
 * 列表/海报用的小图：/cov/<N>.jpg 会 302 到 /local/covers/<N>/1440.webp
 * （1080x1440，约 250KB，还要先等一次慢 302），直接拼 720 版
 * （540x720，约 90~190KB，省掉跳转）。少数只有 1440 版的，
 * 用到时 onError 会回落到 coverUrl。
 */
export function coverThumb(pic: string): string {
  const m = /^\/cov\/(\d+)\.jpg/.exec(pic || '');
  if (m) return `${SITE_ORIGIN}/local/covers/${m[1]}/720.webp`;
  return coverUrl(pic);
}

export function epLabel(n: number): string {
  return n > 0 ? `全 ${n} 集` : '连载中';
}

export async function fetchCatalog(): Promise<DramaItem[]> {
  const res = await fetch('/data/catalog.json');
  if (!res.ok) throw new Error('目录加载失败');
  return (await res.json()) as DramaItem[];
}

/** 详情是按需抓的，不是每部都有；没有就返回 null，页面降级只显示目录信息。 */
export async function fetchDetail(id: number): Promise<DramaDetail | null> {
  const res = await fetch(`/data/details/${id}.json`);
  if (!res.ok) return null;
  return (await res.json()) as DramaDetail;
}
