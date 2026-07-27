'use client';

import { type CSSProperties } from 'react';
import { cn } from '@/lib/utils';

interface SkeletonProps {
  className?: string;
  style?: CSSProperties;
}

function Skeleton({ className, style }: SkeletonProps) {
  return (
    <div
      className={cn('animate-pulse rounded-md bg-muted', className)}
      style={style}
    />
  );
}

// 预设骨架屏组件
function SkeletonCard({ className }: SkeletonProps) {
  return (
    <div className={cn('space-y-3', className)}>
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  );
}

// 固定高度值，避免每次渲染随机
const chartBarHeights = [45, 72, 38, 85, 62, 55, 78, 42, 68, 51, 88, 35, 65, 48, 82, 58, 40, 75, 52, 69];

function SkeletonChart({ className }: SkeletonProps) {
  return (
    <div className={cn('w-full', className)}>
      <div className="flex items-end justify-between h-40 gap-1">
        {chartBarHeights.map((height, i) => (
          <Skeleton
            key={i}
            className="flex-1"
            style={{ height: `${height}%` }}
          />
        ))}
      </div>
    </div>
  );
}

function SkeletonText({ lines = 3, className }: SkeletonProps & { lines?: number }) {
  return (
    <div className={cn('space-y-2', className)}>
      {Array.from({ length: lines }).map((_, i) => (
        <Skeleton
          key={i}
          className="h-4"
          style={{ width: i === lines - 1 ? '60%' : '100%' }}
        />
      ))}
    </div>
  );
}

export { Skeleton, SkeletonCard, SkeletonChart, SkeletonText };
