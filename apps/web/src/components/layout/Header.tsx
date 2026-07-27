'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { clsx } from 'clsx';
import { Menu } from 'lucide-react';
import {
  Logo,
  ConnectionStatus,
  ThemeToggle,
  WebhookConfig,
  HibtTrading,
} from '@/components/header';

const NAV_ITEMS = [
  { href: '/', label: '实时信号' },
  { href: '/regime-analysis', label: '行情分析' },
  { href: '/pipeline', label: '策略工厂' },
  { href: '/futures-lab', label: '合约因子' },
  { href: '/autopilot', label: 'AI Autopilot' },
] as const;

export function Header() {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // 点击外部或路由变化时收起折叠菜单
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [menuOpen]);

  const NavLink = ({ href, label }: { href: string; label: string }) => {
    const isActive = pathname === href;
    return (
      <Link
        href={href}
        className={clsx(
          "text-sm font-medium transition-colors hover:text-primary",
          isActive ? "text-primary" : "text-muted-foreground"
        )}
      >
        {label}
      </Link>
    );
  };

  return (
    <header className="h-16 border-b border-border bg-card/80 backdrop-blur-sm sticky top-0 z-50">
      <div className="h-full px-3 sm:px-4 flex items-center justify-between gap-3">
        {/* 左侧: Logo + Nav */}
        <div className="flex min-w-0 items-center gap-3 lg:gap-6 xl:gap-8">
          <Logo />
          <HibtTrading />

          {/* Navigation (宽屏平铺) */}
          <nav className="hidden xl:flex items-center gap-6 whitespace-nowrap">
            {NAV_ITEMS.map((item) => (
              <NavLink key={item.href} href={item.href} label={item.label} />
            ))}
          </nav>

          {/* Navigation (窄屏折叠菜单, 保证任何宽度下菜单都可达) */}
          <div className="relative xl:hidden" ref={menuRef}>
            <button
              onClick={() => setMenuOpen((v) => !v)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-border text-sm text-muted-foreground hover:text-primary hover:border-primary/50 transition-colors"
              aria-label="导航菜单"
              aria-expanded={menuOpen}
            >
              <Menu className="w-4 h-4" />
              <span className="hidden sm:inline">菜单</span>
            </button>
            {menuOpen && (
              <div className="absolute left-0 top-full mt-2 min-w-[160px] rounded-md border border-border bg-card shadow-lg py-1">
                {NAV_ITEMS.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={clsx(
                      "block px-4 py-2 text-sm transition-colors hover:bg-muted",
                      pathname === item.href ? "text-primary" : "text-muted-foreground"
                    )}
                  >
                    {item.label}
                  </Link>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 右侧: 状态 + Webhook + 主题切换 */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-3">
          <div className="hidden md:block"><ConnectionStatus /></div>
          <div className="hidden md:block h-6 w-px bg-border" />
          <WebhookConfig />
          <div className="hidden sm:block h-6 w-px bg-border" />
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
