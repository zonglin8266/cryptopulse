'use client';

import { forwardRef, type HTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: 'default' | 'accent' | 'success' | 'warning' | 'danger' | 'neutral' | 'live';
  size?: 'sm' | 'md' | 'lg';
}

const Badge = forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className, variant = 'default', size = 'md', children, ...props }, ref) => {
    const baseStyles =
      'inline-flex items-center gap-1.5 font-medium rounded-full transition-colors';

    const variants = {
      default: 'bg-muted text-muted-foreground border border-border',
      accent: 'bg-accent/10 text-accent border border-accent/20',
      success: 'bg-bull-muted text-bull border border-bull/20',
      warning: 'bg-warning/10 text-warning border border-warning/20',
      danger: 'bg-bear-muted text-bear border border-bear/20',
      neutral: 'bg-neutral/10 text-neutral border border-neutral/20',
      live: 'bg-bull-muted text-bull border border-bull/20',
    };

    const sizes = {
      sm: 'px-2 py-0.5 text-xs',
      md: 'px-2.5 py-1 text-xs',
      lg: 'px-3 py-1.5 text-sm',
    };

    return (
      <span
        ref={ref}
        className={cn(baseStyles, variants[variant], sizes[size], className)}
        {...props}
      >
        {variant === 'live' && (
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-bull opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-bull" />
          </span>
        )}
        {children}
      </span>
    );
  }
);

Badge.displayName = 'Badge';

export { Badge };
