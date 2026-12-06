'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  ArrowLeft,
  ExternalLink,
  Loader2,
  Play,
  SkipForward,
} from 'lucide-react';
import {
  coverThumb,
  coverUrl,
  epLabel,
  fetchCatalog,
  fetchDetail,
  type DramaDetail,
  type DramaItem,
} from '../lib/data';
import {
  formatTime,
  getProgress,
  getWatchedEps,
  recordPlay,
  saveProgress,
} from '../lib/history';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';

function DetailInner() {
  const params = useSearchParams();
  const id = Number(params.get('id') || 0);
  const [item, setItem] = useState<DramaItem | null>(null);
  const [detail, setDetail] = useState<DramaDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [playing, setPlaying] = useState(0);
  const [playUrl, setPlayUrl] = useState('');
  const [playBusy, setPlayBusy] = useState(false);
  const [playErr, setPlayErr] = useState('');
  const [resumeNote, setResumeNote] = useState('');
  const [retryNote, setRetryNote] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [watched, setWatched] = useState<Set<number>>(new Set());
  const lastSaved = useRef(0);
  const retryCount = useRef(0);
  const resumeAt = useRef(0);
  const didAdvance = useRef(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (!id) {
      setMissing(true);
      return;
    }
    setPlaying(0);
    setPlayUrl('');
    setPlayErr('');
    setResumeNote('');
    setWatched(getWatchedEps(id));
    fetchCatalog()
      .then((list) => {
        const found = list.find((it) => it.id === id) || null;
        setItem(found);
        if (!found) {
          setMissing(true);
          return;
        }
        // 从首页“继续观看”点进来（?ep=N）时直接播那集
        const startEp = Number(params.get('ep') || 0);
        if (startEp >= 1 && startEp <= found.episodes) {
          play(startEp, found);
        }
      })
      .catch(() => setMissing(true));
    fetchDetail(id)
      .then(setDetail)
      .catch(() => setDetail(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function play(n: number, it?: DramaItem) {
    const target = it || item;
    if (!target) return;
    recordPlay(target, n);
    setPlaying(n);
    setPlayBusy(true);
    setPlayErr('');
    setResumeNote('');
    setRetryNote('');
    lastSaved.current = 0;
    retryCount.current = 0;
    resumeAt.current = 0;
    didAdvance.current = false;
    // 直接把中转地址交给播放器；取直链、鉴权都在服务端做
    setPlayUrl(`/api/stream?id=${id}&ep=${n}`);
  }

  // 断点续播：回到上次看到的位置（开头 10 秒内或片尾 15 秒内不续）
  function onLoadedMetadata(e: React.SyntheticEvent<HTMLVideoElement>) {
    setPlayBusy(false);
    const v = e.currentTarget;
    // 刚重试过：回到出错前的位置
    if (resumeAt.current > 0 && v.duration > 0) {
      v.currentTime = Math.min(resumeAt.current, v.duration - 1);
      resumeAt.current = 0;
      return;
    }
    const p = getProgress(id, playing);
    if (p && p.t > 10 && v.duration > 0 && p.t < v.duration - 15) {
      v.currentTime = p.t;
      setResumeNote(`已从 ${formatTime(p.t)} 继续播放`);
    }
  }

  // 播放进度每 5 秒存一次本地，供断点续播和“已看”标记用
  function onTimeUpdate(e: React.SyntheticEvent<HTMLVideoElement>) {
    const v = e.currentTarget;
    // 兜底：快到结尾时直接切下一集（拖到结尾、ended 事件没触发时也生效）
    if (
      v.duration > 0 &&
      v.currentTime >= v.duration - 0.5 &&
      playing > 0 &&
      item &&
      playing < item.episodes &&
      !didAdvance.current
    ) {
      didAdvance.current = true;
      play(playing + 1);
      return;
    }
    const now = Date.now();
    if (now - lastSaved.current < 5000) return;
    lastSaved.current = now;
    if (v.duration > 0) {
      saveProgress(id, playing, v.currentTime, v.duration);
      setWatched(getWatchedEps(id));
    }
  }

  // 播完自动下一集
  function onEnded() {
    if (playing > 0 && item && playing < item.episodes && !didAdvance.current) {
      didAdvance.current = true;
      play(playing + 1);
    }
  }

  // 播到一半断了（上游限速/连接被掐）时自动重试两次，回到出错前的位置；
  // 两次都失败才显示报错，不让一次抖动就把播放器判死刑
  function onVideoError() {
    setPlayBusy(false);
    if (retryCount.current < 2) {
      retryCount.current += 1;
      setRetryNote('网络有点卡，正在重试…');
      const at = videoRef.current ? videoRef.current.currentTime : 0;
      setTimeout(() => {
        resumeAt.current = at;
        setReloadKey((k) => k + 1);
      }, 1500);
      return;
    }
    setRetryNote('');
    setPlayErr(
      '这集暂时播不了，可能是官方接口限流，稍后重试或去原站观看。',
    );
  }

  if (missing) {
    return (
      <main className="mx-auto max-w-[1280px] px-4 pb-12 max-sm:px-3">
        <div className="flex flex-col items-center gap-4 py-20 text-center">
          <p className="text-sm text-muted-foreground">
            没有找到这部剧，可能已下架。
          </p>
          <Button variant="outline" asChild>
            <a href="/">
              <ArrowLeft className="size-4" />
              回首页
            </a>
          </Button>
        </div>
      </main>
    );
  }

  if (!item) {
    return (
      <main className="mx-auto max-w-[1280px] px-4 pb-12 max-sm:px-3">
        <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          正在加载…
        </div>
        <div className="mt-5 flex gap-6 max-sm:gap-3.5">
          <Skeleton className="aspect-[3/4] w-[220px] shrink-0 rounded-xl max-sm:w-[110px]" />
          <div className="min-w-0 flex-1 space-y-3 pt-1">
            <Skeleton className="h-7 w-3/5" />
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-4/5" />
          </div>
        </div>
      </main>
    );
  }

  const eps = detail?.episode_names?.length
    ? detail.episode_names
    : Array.from({ length: item.episodes }, (_, i) => `第${i + 1}集`);

  const meta: string[] = [];
  if (detail?.year) meta.push(`${detail.year}年`);
  if (detail?.area) meta.push(`地区 ${detail.area}`);
  if (detail?.class) meta.push(`题材 ${detail.class}`);
  if (detail?.actor) meta.push(`主演 ${detail.actor}`);
  if (detail?.director) meta.push(`导演 ${detail.director}`);

  return (
    <main className="mx-auto max-w-[1280px] px-4 pb-12 max-sm:px-3">
      <div className="pt-4">
        <Button variant="ghost" size="sm" asChild className="text-primary">
          <a href="/">
            <ArrowLeft className="size-4" />
            回首页
          </a>
        </Button>
      </div>

      <div className="mt-4 flex flex-wrap gap-6 max-sm:flex-nowrap max-sm:gap-3.5">
        <div className="aspect-[3/4] w-[220px] shrink-0 overflow-hidden rounded-xl bg-muted shadow-lg max-sm:w-[110px] max-sm:rounded-lg">
          {item.pic ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={coverThumb(item.pic)}
              alt={item.name}
              className="h-full w-full object-cover"
              onError={(e) => {
                const img = e.target as HTMLImageElement;
                if (!img.dataset.fb) {
                  img.dataset.fb = '1';
                  img.src = coverUrl(item.pic);
                } else {
                  img.style.display = 'none';
                }
              }}
            />
          ) : null}
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="text-[26px] font-bold leading-tight max-sm:text-[19px]">
            {item.name}
          </h1>
          <div className="mt-3 flex flex-wrap gap-2">
            <Badge>{item.type_name}</Badge>
            {item.remark && <Badge variant="secondary">{item.remark}</Badge>}
            <Badge variant="secondary">{epLabel(item.episodes)}</Badge>
          </div>
          {meta.length > 0 && (
            <p className="mt-3 text-[13px] leading-7 text-muted-foreground">
              {meta.join(' · ')}
            </p>
          )}
          <p className="mt-2 text-sm leading-7 text-foreground/85">
            {detail?.synopsis || '暂无简介。'}
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Button asChild>
              <a
                href="https://www.hgdj.bot/pc/index.t429.html#tgWebAppPlatform=web"
                target="_blank"
                rel="noreferrer"
              >
                去原站观看
                <ExternalLink className="size-4" />
              </a>
            </Button>
            <span className="text-xs text-muted-foreground">
              播不了时可去原站观看
            </span>
          </div>
        </div>
      </div>

      <Separator className="my-8" />

      <section>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Play className="size-4 text-primary" />
          在线播放
          <span className="text-[13px] font-normal text-muted-foreground">
            点一集直接看，直连官方资源
          </span>
        </h2>
        {playBusy && (
          <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            正在加载第{playing}集…
          </p>
        )}
        {playErr && (
          <p className="mt-4 text-[13px] text-destructive">{playErr}</p>
        )}
        {retryNote && !playErr && (
          <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {retryNote}
          </p>
        )}
        {playUrl && (
          <div className="mb-6 mt-4">
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <video
              ref={videoRef}
              key={playUrl + '#' + reloadKey}
              className="block max-h-[70vh] w-full rounded-xl bg-black ring-1 ring-border"
              src={playUrl}
              controls
              autoPlay
              playsInline
              onLoadedMetadata={onLoadedMetadata}
              onTimeUpdate={onTimeUpdate}
              onEnded={onEnded}
              onCanPlay={(e) => {
                setPlayBusy(false);
                setRetryNote('');
                // 选集那次点击已是用户手势，这里主动 play 一次，
                // 否则部分浏览器只加载画面不自动开播，还得再点一次播放键
                const p = e.currentTarget.play();
                if (p) p.catch(() => {});
              }}
              onError={onVideoError}
            />
            <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              正在播放第{playing}集 · 在线直连官方资源，本站不下载、不存储视频
              {playing > 0 && playing < item.episodes && (
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-2 rounded-full border-primary/60 text-primary hover:bg-primary/10 hover:text-primary"
                  onClick={() => play(playing + 1)}
                >
                  下一集
                  <SkipForward className="size-3.5" />
                </Button>
              )}
            </p>
            {resumeNote && (
              <p className="mt-1.5 text-xs text-primary">{resumeNote}</p>
            )}
          </div>
        )}
        <h2 className="text-lg font-semibold">
          选集
          <span className="ml-2 text-[13px] font-normal text-muted-foreground">
            共 {eps.length} 集
          </span>
        </h2>
        {eps.length ? (
          <div className="mt-3.5 grid grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-2.5 max-sm:grid-cols-[repeat(auto-fill,minmax(64px,1fr))] max-sm:gap-2">
            {eps.map((name, i) => {
              const n = i + 1;
              const isPlaying = playing === n;
              const isWatched = watched.has(n) && !isPlaying;
              return (
                <Button
                  key={i}
                  variant={isPlaying ? 'default' : 'outline'}
                  title={name}
                  onClick={() => play(n)}
                  className="relative min-h-11"
                >
                  第{n}集
                  {isWatched && (
                    <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary" />
                  )}
                </Button>
              );
            })}
          </div>
        ) : (
          <p className="py-8 text-center text-sm text-muted-foreground">
            暂无分集信息。
          </p>
        )}
      </section>
    </main>
  );
}

export default function DramaPage() {
  return (
    <Suspense>
      <DetailInner />
    </Suspense>
  );
}
