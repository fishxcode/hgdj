'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Play,
  Search,
  SearchX,
  X,
} from 'lucide-react';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

const PER_PAGE = 24;

type SortKey = 'new' | 'eps' | 'name';

const GRID_CLASS =
  'grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-4 max-sm:grid-cols-[repeat(auto-fill,minmax(104px,1fr))] max-sm:gap-2.5';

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
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-10 border-b border-border bg-background/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center gap-3.5 px-4 py-3 max-sm:px-3">
          <a href="/" className="text-[22px] font-bold tracking-wide text-primary">
            黄果短剧
          </a>
          <span className="text-[13px] text-muted-foreground">
            {catalog.length ? `共 ${catalog.length} 部` : '目录加载中…'}
          </span>
          <div className="relative ml-auto min-w-[200px] max-w-[320px] flex-1 max-sm:order-3 max-sm:min-w-0 max-sm:max-w-none max-sm:flex-[1_1_100%]">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜剧名…"
              type="search"
              className="pl-9 pr-9"
            />
            {query && (
              <button
                onClick={() => setQuery('')}
                aria-label="清空搜索"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            )}
          </div>
        </div>
        <nav className="mx-auto flex max-w-[1280px] items-center gap-2 px-4 pb-3 max-sm:px-3">
          <div className="scrollbar-hide flex flex-1 items-center gap-2 overflow-x-auto max-sm:flex-nowrap">
            {categories.map((c) => (
              <Button
                key={c}
                size="sm"
                variant={c === category ? 'default' : 'outline'}
                className="shrink-0 rounded-full"
                onClick={() => pickCategory(c)}
              >
                {c}
                {c !== '全部' && counts.get(c) !== undefined && (
                  <span className="opacity-70">{counts.get(c)}</span>
                )}
              </Button>
            ))}
          </div>
          <div className="shrink-0">
            <Select
              value={sort}
              onValueChange={(v) => {
                setSort(v as SortKey);
                setPage(1);
              }}
            >
              <SelectTrigger className="w-[112px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="new">最新入库</SelectItem>
                <SelectItem value="eps">集数最多</SelectItem>
                <SelectItem value="name">按名称</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </nav>
      </header>

      <main className="mx-auto max-w-[1280px] px-4 pb-12 max-sm:px-3">
        {error && (
          <p className="py-8 text-center text-sm text-destructive">{error}</p>
        )}

        {showHistory && (
          <section className="mt-5">
            <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold">
              <Play className="size-4 text-primary" />
              继续观看
            </h2>
            <div className="scrollbar-hide flex gap-3 overflow-x-auto pb-1 [scroll-snap-type:x_mandatory]">
              {history.map((h) => {
                const p = getProgress(h.id, h.ep);
                const pct =
                  p && p.d > 0 ? Math.min(100, (p.t / p.d) * 100) : 0;
                return (
                  <div
                    key={h.id}
                    className="relative w-[120px] shrink-0 [scroll-snap-align:start]"
                  >
                    <a
                      href={`/drama.html?id=${h.id}&ep=${h.ep}`}
                      className="relative block aspect-[3/4] overflow-hidden rounded-lg bg-muted"
                    >
                      <span className="absolute inset-0 flex items-center justify-center text-4xl text-muted-foreground/40">
                        {h.name.slice(0, 1)}
                      </span>
                      {h.pic ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={coverThumb(h.pic)}
                          alt={h.name}
                          loading="lazy"
                          decoding="async"
                          className="relative h-full w-full object-cover"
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
                      {pct > 0 && (
                        <Progress
                          value={pct}
                          className="absolute bottom-0 left-0 right-0 h-[3px] rounded-none bg-white/25"
                        />
                      )}
                    </a>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="从继续观看中移除"
                      onClick={() => dropHistory(h.id)}
                      className="absolute right-1 top-1 size-6 rounded-full bg-black/65 text-white hover:bg-black/80 hover:text-white"
                    >
                      <X className="size-3" />
                    </Button>
                    <a
                      href={`/drama.html?id=${h.id}&ep=${h.ep}`}
                      className="mt-1.5 block truncate text-[13px] hover:text-primary"
                    >
                      {h.name}
                    </a>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      第{h.ep}集
                      {p && p.t > 5 ? ` · 看到 ${formatTime(p.t)}` : ''}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {!error && !catalog.length && (
          <section className={`${GRID_CLASS} mt-5`} aria-hidden="true">
            {Array.from({ length: 24 }, (_, i) => (
              <div key={i} className="space-y-2">
                <Skeleton className="aspect-[3/4] w-full rounded-xl" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-3/5" />
              </div>
            ))}
          </section>
        )}

        {!error && catalog.length > 0 && filtered.length === 0 && (
          <div className="flex flex-col items-center gap-2 py-16 text-center">
            <SearchX className="size-8 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">
              没有找到相关剧集，换个关键词试试。
            </p>
          </div>
        )}

        <section className={`${GRID_CLASS} mt-5`}>
          {view.map((it) => (
            <a key={it.id} href={`/drama.html?id=${it.id}`} className="group block">
              <span className="relative block aspect-[3/4] overflow-hidden rounded-xl bg-muted">
                <span className="absolute inset-0 flex items-center justify-center text-4xl text-muted-foreground/40">
                  {it.name.slice(0, 1)}
                </span>
                {it.pic ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={coverThumb(it.pic)}
                    alt={it.name}
                    loading="lazy"
                    decoding="async"
                    className="relative h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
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
                <Badge className="absolute left-2 top-2 border-transparent bg-black/65 text-primary">
                  {it.type_name}
                </Badge>
                {it.episodes > 0 && (
                  <Badge className="absolute bottom-2 right-2 border-transparent bg-black/65 text-white">
                    {epLabel(it.episodes)}
                  </Badge>
                )}
              </span>
              <span className="mt-2 block truncate text-sm transition-colors group-hover:text-primary">
                {it.name}
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {it.remark || epLabel(it.episodes)}
              </span>
            </a>
          ))}
        </section>

        {pages > 1 && (
          <div className="mt-7 flex items-center justify-center gap-4 text-[13px] text-muted-foreground">
            <Button
              variant="outline"
              disabled={cur <= 1}
              onClick={() => gotoPage(cur - 1)}
            >
              <ChevronLeft className="size-4" />
              上一页
            </Button>
            <span>
              {cur} / {pages} 页（{filtered.length} 部）
            </span>
            <Button
              variant="outline"
              disabled={cur >= pages}
              onClick={() => gotoPage(cur + 1)}
            >
              下一页
              <ChevronRight className="size-4" />
            </Button>
          </div>
        )}

        <footer className="mt-8 text-center text-xs text-muted-foreground/70">
          在线直连官方资源播放 · 本站不下载、不存储视频
        </footer>
      </main>

      <Button
        size="icon"
        aria-label="回到顶部"
        onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        className={`fixed bottom-5 right-4 z-20 size-11 rounded-full shadow-lg transition-opacity ${
          showTop ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <ArrowUp className="size-5" />
      </Button>
    </div>
  );
}
