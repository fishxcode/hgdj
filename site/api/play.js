// GET /api/play?id=<剧 id>&ep=<集号>
//
// 在线播放代理：浏览器点选集 -> 本函数实时向官方接口领票、取移动端详情，
// 拿到该集带签名的 m3u8 链接，跟随 302 拿到 MP4 直链后返回给播放器。
// 全程只做实时转发，不下载、不存储任何视频文件。
// 签名约 15 分钟过期，所以现取现用，不缓存。

const BASE = 'https://www.hgdj.bot';
const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Linux; Android 11; Pixel 5) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 Telegram-Android/11.2.0',
  Accept: 'application/json',
  Referer: BASE + '/pc/index.t429.html',
  Origin: BASE,
};

async function fetchJson(url, timeoutMs) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), timeoutMs || 15000);
  try {
    const r = await fetch(url, { headers: HEADERS, signal: c.signal });
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const id = Number(req.query.id || 0);
    const ep = Number(req.query.ep || 1);
    if (!id || ep < 1) return res.status(400).json({ error: 'bad params' });

    // 1. 领票（详情票，一票一用，60 秒过期）
    const tkBody = await fetchJson(BASE + '/h5sign.php?id=' + id);
    const tk = (((tkBody || {}).data || {}).tickets || [])[0];
    if (!tk || !tk.ts || !tk.sig) {
      return res.status(502).json({ error: 'ticket failed' });
    }

    // 2. 移动端详情，拿到每集带签名的 m3u8 链接
    const q = new URLSearchParams({
      action: 'detail',
      id: String(id),
      ts: String(tk.ts),
      nonce: String(tk.nonce),
      sig: String(tk.sig),
    });
    const dBody = await fetchJson(BASE + '/h5api.php?' + q.toString(), 20000);
    const data = (dBody || {}).data || {};
    const eps = data.episodes || [];
    const item = eps.find((e) => Number(e.ep) === ep) || eps[ep - 1];
    if (!item || !item.url) {
      return res.status(404).json({ error: 'episode not found' });
    }

    // 3. 跟随 302 拿到 MP4 直链，交给播放器
    const m = await fetch(BASE + item.url, {
      redirect: 'manual',
      headers: {
        'User-Agent': HEADERS['User-Agent'],
        Referer: HEADERS.Referer,
      },
    });
    const loc = m.headers.get('location');
    const url = loc
      ? (loc.startsWith('http') ? loc : BASE + loc)
      : BASE + item.url;

    return res.status(200).json({
      id,
      ep,
      name: item.name || '第' + ep + '集',
      url,
    });
  } catch (e) {
    return res.status(502).json({ error: String((e && e.message) || e) });
  }
};
