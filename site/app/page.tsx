'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  TYPE_ORDER,
  coverThumb,
  coverUrl,
  epLabel,
  fetchCatalog,
  type DramaItem,
} from './lib/data';
import {
  formatTime,
  getHistory,
  getProgress,
  removeHistory,
  type HistoryItem,
} from './lib/history';

const PER_PAGE = 24;

type SortKey = 'new' | 'eps' | 'name';

export default function Home() {
  const [catalog, setCatalog] = useState<DramaItem[]>([]);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [category, setCategory] = useState('全部');
  const [sort, setSort] = useState<SortKey>('new');
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [showTop, setShowTop] = useState(false);

  useEffect(() => {
    fetchCatalog()
      .then(setCatalog)
      .catch(() => setError('目录加载失败，请刷新重试'));
    setHistory(getHistory());
  }, []);

  // 回到顶部按钮：滚过一屏才出现
  useEffect(() => {
    const onScroll = () => setShowTop(window.scrollY > 600);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // 搜索防抖：边输边全量过滤会反复重渲染
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(query.trim());
      setPage(1);
    }, 150);
    return () => clearTimeout(t);
  }, [query]);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of catalog) m.set(it.type_name, (m.get(it.type_name) || 0) + 1);
    return m;
  }, [catalog]);

  const categories = useMemo(() => {
    const names = TYPE_ORDER.filter((n) => counts.has(n));
    for (const n of counts.keys()) if (!names.includes(n)) names.push(n);
    return ['全部', ...names];
  }, [counts]);

  const filtered = useMemo(() => {
    let list = catalog;
    if (category !== '全部') list = list.filter((it) => it.type_name === category);
    const q = debouncedQuery;
    if (q) list = list.filter((it) => it.name.includes(q));
    const sorted = [...list];
    if (sort === 'new') sorted.sort((a, b) => b.id - a.id);
    else if (sort === 'eps') sorted.sort((a, b) => b.episodes - a.episodes);
    else sorted.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    return sorted;
  }, [catalog, category, debouncedQuery, sort]);

  const pages = Math.max(1, Math.ceil(filtered.length / PER_PAGE));
  const cur = Math.min(page, pages);
  const view = filtered.slice((cur - 1) * PER_PAGE, cur * PER_PAGE);

  function pickCategory(c: string) {
    setCategory(c);
    setPage(1);
  }

  function gotoPage(p: number) {
    setPage(p);
    // 翻页后回到顶部，否则新一页的卡片在屏幕上方看不到
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function dropHistory(id: number) {
    removeHistory(id);
    setHistory(getHistory());
  }

  const showHistory =
    history.length > 0 && !debouncedQuery && category === '全部';

  return (
    <main className="page">
      <header className="header">
        <div className="header-in">
          <a className="logo" href="/">
            黄果短剧
          </a>
          <span className="header-sub">
            {catalog.length ? `共 ${catalog.length} 部` : '目录加载中…'}
          </span>
          <input
            className="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜剧名…"
            type="search"
          />
        </div>
        <nav className="tabs">
          {categories.map((c) => (
            <button
              key={c}
              className={c === category ? 'tab on' : 'tab'}
              onClick={() => pickCategory(c)}
            >
              {c}
              {c !== '全部' && counts.get(c) !== undefined
                ? ` ${counts.get(c)}`
                : ''}
            </button>
          ))}
          <span className="sort-wrap">
            <select
              className="sort"
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as SortKey);
                setPage(1);
              }}
            >
              <option value="new">最新入库</option>
              <option value="eps">集数最多</option>
              <option value="name">按名称</option>
            </select>
          </span>
        </nav>
      </header>

      {error && <p className="notice">{error}</p>}

      {showHistory && (
        <section className="hist-sec">
          <h2 className="sec-title hist-title">继续观看</h2>
          <div className="hist-row">
            {history.map((h) => {
              const p = getProgress(h.id, h.ep);
              const pct =
                p && p.d > 0 ? Math.min(100, (p.t / p.d) * 100) : 0;
              return (
                <div key={h.id} className="hist-card">
                  <a
                    className="hist-cover"
                    href={`/drama.html?id=${h.id}&ep=${h.ep}`}
                  >
                    {h.pic ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={coverThumb(h.pic)}
                        alt={h.name}
                        loading="lazy"
                        decoding="async"
                        onError={(e) => {
                          const img = e.target as HTMLImageElement;
                          if (!img.dataset.fb) {
                            img.dataset.fb = '1';
                            img.src = coverUrl(h.pic);
                          } else {
                            img.style.display = 'none';
                          }
                        }}
                      />
                    ) : null}
                    <span className="cover-fallback">
                      {h.name.slice(0, 1)}
                    </span>
                    {pct > 0 && (
                      <span className="hist-bar">
                        <span style={{ width: `${pct}%` }} />
                      </span>
                    )}
                  </a>
                  <button
                    className="hist-x"
                    aria-label="从继续观看中移除"
                    onClick={() => dropHistory(h.id)}
                  >
                    ×
                  </button>
                  <a
                    className="hist-name"
                    href={`/drama.html?id=${h.id}&ep=${h.ep}`}
                  >
                    {h.name}
                  </a>
                  <span className="hist-ep">
                    第{h.ep}集
                    {p && p.t > 5
                      ? ` · 看到 ${formatTime(p.t)}`
                      : ''}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {!error && !catalog.length && (
        <section className="grid" aria-hidden="true">
          {Array.from({ length: 24 }, (_, i) => (
            <span key={i} className="card skel-card">
              <span className="cover skel" />
              <span className="skel-line" />
              <span className="skel-line short" />
            </span>
          ))}
        </section>
      )}
      {!error && catalog.length > 0 && filtered.length === 0 && (
        <p className="notice">没有找到相关剧集，换个关键词试试。</p>
      )}

      <section className="grid">
        {view.map((it) => (
          <a key={it.id} className="card" href={`/drama.html?id=${it.id}`}>
            <span className="cover">
              {it.pic ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={coverThumb(it.pic)}
                  alt={it.name}
                  loading="lazy"
                  decoding="async"
                  onError={(e) => {
                    const img = e.target as HTMLImageElement;
                    // 720 版不存在时回落到原图（会 302 到 1440 版）
                    if (!img.dataset.fb) {
                      img.dataset.fb = '1';
                      img.src = coverUrl(it.pic);
                    } else {
                      img.style.display = 'none';
                    }
                  }}
                />
              ) : null}
              <span className="cover-fallback">{it.name.slice(0, 1)}</span>
              <span className="badge">{it.type_name}</span>
              {it.episodes > 0 && (
                <span className="ep-badge">{epLabel(it.episodes)}</span>
              )}
            </span>
            <span className="card-name">{it.name}</span>
            <span className="card-meta">{it.remark || epLabel(it.episodes)}</span>
          </a>
        ))}
      </section>

      {pages > 1 && (
        <div className="pager">
          <button disabled={cur <= 1} onClick={() => gotoPage(cur - 1)}>
            上一页
          </button>
          <span>
            {cur} / {pages} 页（{filtered.length} 部）
          </span>
          <button disabled={cur >= pages} onClick={() => gotoPage(cur + 1)}>
            下一页
          </button>
        </div>
      )}

      <button
        className={showTop ? 'to-top show' : 'to-top'}
        aria-label="回到顶部"
        onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
      >
        ↑
      </button>

      <footer className="footer">
        在线直连官方资源播放 · 本站不下载、不存储视频
      </footer>
    </main>
  );
}
