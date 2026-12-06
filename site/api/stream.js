// GET /api/stream?id=<剧 id>&ep=<集号>
//
// 在线播放中转：实时取官方 MP4 直链，把视频字节按 Range 分片流式转发给浏览器。
//
// 必须经本站同源中转，原因：官方 MP4 响应带
//   Cross-Origin-Resource-Policy: same-site
// 浏览器会拦截跨站 <video> 加载（网络面板显示“已屏蔽：CORP 不是 same-site”），
// 直接拿直链放 <video> 里播不了；直接打开直链能播（顶级导航不受 CORP 限制），
// curl 能下（不执行 CORP）。经本站同源转发后，CORP 不再拦截。
//
// 速度：官方对单连接限速（约 30~70KB/s），单线程转发跟不上码率会卡顿，
// 所以一个分片内部再拆成 4 路并行取、按顺序写出（实测可到 4 倍左右）。
// 全程只做实时转发，不下载、不存储任何视频文件。直链在同容器内按 e 参数
// 缓存，避免每个分片都重新领票。

const { Readable } = require('stream');

const BASE = 'https://www.hgdj.bot';
const UA =
  'Mozilla/5.0 (Linux; Android 11; Pixel 5) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 Telegram-Android/11.2.0';
const HEADERS = {
  'User-Agent': UA,
  Accept: 'application/json',
  Referer: BASE + '/pc/index.t429.html',
  Origin: BASE,
};

const CHUNK = 1024 * 1024; // 单次响应最多 1MB
const PART = 256 * 1024; // 分片内并行取的子块大小
const WORKERS = 4; // 8 路实测反而更差（第二片 413 秒才断，疑似触发上游限速），4 路最稳

// key `${id}:${ep}` -> { url, expMs }
const urlCache = new Map();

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

async function resolveMp4(id, ep) {
  const key = id + ':' + ep;
  const hit = urlCache.get(key);
  if (hit && hit.expMs > Date.now() + 60000) return hit.url;

  // 1. 领票（详情票，一票一用，60 秒过期）
  const tkBody = await fetchJson(BASE + '/h5sign.php?id=' + id);
  const tk = (((tkBody || {}).data || {}).tickets || [])[0];
  if (!tk || !tk.ts || !tk.sig) throw new Error('ticket failed');

  // 2. 移动端详情，拿到该集带签名的 m3u8 链接
  const q = new URLSearchParams({
    action: 'detail',
    id: String(id),
    ts: String(tk.ts),
    nonce: String(tk.nonce),
    sig: String(tk.sig),
  });
  const dBody = await fetchJson(BASE + '/h5api.php?' + q.toString(), 20000);
  const eps = ((dBody || {}).data || {}).episodes || [];
  const item = eps.find((e) => Number(e.ep) === ep) || eps[ep - 1];
  if (!item || !item.url) throw new Error('episode not found');

  // 3. 跟随 302 拿到 MP4 直链
  const m = await fetch(BASE + item.url, {
    redirect: 'manual',
    headers: { 'User-Agent': UA, Referer: HEADERS.Referer },
  });
  const loc = m.headers.get('location');
  const url = loc
    ? (loc.startsWith('http') ? loc : BASE + loc)
    : BASE + item.url;

  // e 参数是过期时间戳（秒），缓存到过期前 1 分钟
  let expMs = Date.now() + 10 * 60 * 1000;
  try {
    const e = Number(new URL(url).searchParams.get('e')) * 1000;
    if (e > Date.now()) expMs = e;
  } catch (_) {}
  urlCache.set(key, { url, expMs });
  return url;
}

function fetchRange(url, start, end, attempt) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), 25000);
  return fetch(url, {
    signal: c.signal,
    headers: {
      'User-Agent': UA,
      Referer: HEADERS.Referer,
      Range: 'bytes=' + start + '-' + end,
    },
  })
    .finally(() => clearTimeout(t))
    .catch((e) => {
      // 单片被上游掐断时重试一次；持续限速（2KB/s 这种）重试也救不了，
      // 由播放器端重试接力，函数不至于无限挂起
      if ((attempt || 0) < 1) return fetchRange(url, start, end, (attempt || 0) + 1);
      throw e;
    });
}

function pipeBody(webBody, nodeRes) {
  return new Promise((resolve, reject) => {
    const s = Readable.fromWeb(webBody);
    s.on('error', reject);
    s.on('end', resolve);
    s.pipe(nodeRes, { end: false });
  });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  try {
    const id = Number(req.query.id || 0);
    const ep = Number(req.query.ep || 1);
    if (!id || ep < 1) {
      res.statusCode = 400;
      return res.end('bad params');
    }
    const url = await resolveMp4(id, ep);

    // 浏览器要的 Range，超出 1MB 的按 1MB 截断返回 206
    const range = req.headers.range || '';
    const m = /^bytes=(\d+)-(\d*)$/.exec(range);
    const start = m ? Number(m[1]) : 0;
    let end = m && m[2] ? Number(m[2]) : start + CHUNK - 1;
    if (end - start + 1 > CHUNK) end = start + CHUNK - 1;
    const totalLen = end - start + 1;

    // 拆成 4 路并行取，按顺序写出
    const parts = [];
    for (let s = start; s <= end; s += PART) {
      parts.push([s, Math.min(s + PART - 1, end)]);
    }
    // 按批并行取（每批最多 4 路），结果按顺序写出
    const all = [];
    for (let i = 0; i < parts.length; i += WORKERS) {
      const batch = parts.slice(i, i + WORKERS);
      const rs = await Promise.all(
        batch.map(([s, e]) => fetchRange(url, s, e)),
      );
      all.push(...rs);
    }
    const first = all[0];
    if (!first || (first.status !== 206 && first.status !== 416)) {
      res.statusCode = 502;
      return res.end('upstream error ' + (first ? first.status : 'noresp'));
    }
    const cr0 = first.headers.get('content-range') || '';
    const totalMatch = /\/(\d+)$/.exec(cr0);
    const total = totalMatch ? Number(totalMatch[1]) : null;
    const headers = {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    };
    if (first.status === 416) {
      if (cr0) headers['Content-Range'] = cr0;
      res.writeHead(416, headers);
      return res.end();
    }
    headers['Content-Range'] =
      'bytes ' + start + '-' + end + '/' + (total === null ? '*' : total);
    headers['Content-Length'] = String(totalLen);
    res.writeHead(206, headers);
    for (const r of all) {
      if (r.body) await pipeBody(r.body, res);
    }
    res.end();
  } catch (e) {
    if (!res.headersSent) {
      res.statusCode = 502;
      res.end('play failed');
    } else {
      try {
        res.end();
      } catch (_) {}
    }
  }
};
