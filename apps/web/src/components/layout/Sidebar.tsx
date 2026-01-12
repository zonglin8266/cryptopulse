'use client';

import { type ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface SidebarProps {
  children: ReactNode;
  className?: string;
  width?: 'sm' | 'md' | 'lg';
}

export function Sidebar({ children, className, width = 'md' }: SidebarProps) {
  const widths = {
    sm: 'w-80',
    md: 'w-88',
    lg: 'w-100',
  };

  return (
    <aside
      className={cn(
        'h-full border-l border-border bg-card overflow-y-auto',
        widths[width],
        className
      )}
    >
      {children}
    </aside>
  );
}
