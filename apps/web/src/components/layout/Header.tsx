'use client';

import {
  Logo,
  ConnectionStatus,
  ThemeToggle,
  WebhookConfig,
} from '@/components/header';

export function Header() {
  return (
    <header className="h-16 border-b border-border bg-card/80 backdrop-blur-sm sticky top-0 z-50">
      <div className="h-full px-4 flex items-center justify-between">
        {/* 左侧: Logo */}
        <div className="flex items-center gap-6">
          <Logo />
        </div>

        {/* 右侧: 状态 + Webhook + 主题切换 */}
        <div className="flex items-center gap-3">
          <ConnectionStatus />
          <div className="h-6 w-px bg-border" />
          <WebhookConfig />
          <div className="h-6 w-px bg-border" />
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
