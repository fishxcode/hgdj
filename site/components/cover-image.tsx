'use client';

import { useState } from 'react';
import { coverThumb, coverUrl } from '@/app/lib/data';
import { cn } from '@/lib/utils';

/**
 * 封面图：加载时显示脉冲占位（而不是静止的灰块），解码完淡入；
 * 720 版不存在时回落到原图，两版都失败才显示首字。
 * eager=true 时优先加载（首屏的几张），其余懒加载。
 */
export function CoverImage({
  pic,
  name,
  className,
  eager = false,
  children,
}: {
  pic: string;
  name: string;
  className?: string;
  eager?: boolean;
  children?: React.ReactNode;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [fallback, setFallback] = useState(false);

  return (
    <span className={cn('relative block overflow-hidden bg-muted', className)}>
      {!loaded && !failed && (
        <span className="absolute inset-0 animate-pulse bg-accent" />
      )}
      <span className="absolute inset-0 flex items-center justify-center text-4xl text-muted-foreground/40">
        {name.slice(0, 1)}
      </span>
      {pic && !failed && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={fallback ? coverUrl(pic) : coverThumb(pic)}
          alt={name}
          loading={eager ? 'eager' : 'lazy'}
          fetchPriority={eager ? 'high' : 'low'}
          decoding="async"
          className={cn(
            'relative h-full w-full object-cover transition-all duration-300 group-hover:scale-105',
            loaded ? 'opacity-100' : 'opacity-0'
          )}
          onLoad={() => setLoaded(true)}
          onError={(e) => {
            const img = e.target as HTMLImageElement;
            if (!fallback) {
              setFallback(true);
              img.src = coverUrl(pic);
            } else {
              setFailed(true);
            }
          }}
        />
      )}
      {children}
    </span>
  );
}
