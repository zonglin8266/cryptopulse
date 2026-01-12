# CryptoPulse 设计系统规范

> 专为加密货币交易信号系统定制的极简现代设计语言

## 目录

1. [设计理念](#设计理念)
2. [设计标记系统](#设计标记系统)
3. [排版系统](#排版系统)
4. [间距与布局](#间距与布局)
5. [组件规范](#组件规范)
6. [动效系统](#动效系统)
7. [响应式策略](#响应式策略)
8. [无障碍设计](#无障碍设计)
9. [实施指南](#实施指南)

---

## 设计理念

### 核心原则

**结构清晰，细节鲜明。** CryptoPulse 的设计融合了现代 SaaS 产品的专业感与金融交易界面的精准性。我们追求一种微妙的平衡：数量上的克制，执行上的自信。

**适用于交易场景的设计：**
- 信息密度适中 — 关键数据一目了然
- 视觉层次分明 — 信号状态即时可辨
- 色彩语义明确 — 涨跌信号直观清晰

### 视觉氛围

**情感关键词：**
- **自信** — 醒目的信号展示、鲜明的渐变色彩
- **精致** — 双字体系统、精心考量的阴影层次
- **生动** — 脉冲指示器、实时数据流动感
- **专业** — 干净的卡片布局、精准的数据展示
- **现代** — 渐变文字、玻璃质感元素

### 设计 DNA

#### 1. 标志性渐变（主题色）
电光蓝渐变 `#0052FF → #4D7CFF` 是系统的视觉核心，代表"行动"与"重点"。

**出现位置：**
- 主按钮背景
- 重要标题关键词
- 信号强度指示器
- 选中/激活状态

#### 2. 交易色彩语义
- **看涨 (Bull)**: `#22C55E` — 绿色系
- **看跌 (Bear)**: `#EF4444` — 红色系
- **中性 (Neutral)**: `#64748B` — 灰色系

#### 3. 双主题支持
系统支持浅色/深色双主题，深色主题针对交易场景优化：
- 减少长时间盯盘的眼部疲劳
- 让涨跌信号更加突出
- 营造专业交易氛围

---

## 设计标记系统

### 色彩 (Colors)

#### 浅色主题 (Light Mode)

```css
:root {
  /* 基础色 */
  --background: #FAFAFA;
  --foreground: #0F172A;
  
  /* 表面色 */
  --card: #FFFFFF;
  --card-foreground: #0F172A;
  --muted: #F1F5F9;
  --muted-foreground: #64748B;
  
  /* 边框 */
  --border: #E2E8F0;
  --ring: #0052FF;
  
  /* 强调色 */
  --accent: #0052FF;
  --accent-secondary: #4D7CFF;
  --accent-foreground: #FFFFFF;
  
  /* 交易色 */
  --bull: #22C55E;
  --bull-muted: rgba(34, 197, 94, 0.1);
  --bear: #EF4444;
  --bear-muted: rgba(239, 68, 68, 0.1);
  --neutral: #64748B;
  
  /* 状态色 */
  --success: #22C55E;
  --warning: #F59E0B;
  --error: #EF4444;
  --info: #0052FF;
}
```

#### 深色主题 (Dark Mode)

```css
:root.dark {
  /* 基础色 */
  --background: #0A0A0B;
  --foreground: #FAFAFA;
  
  /* 表面色 */
  --card: #121214;
  --card-foreground: #FAFAFA;
  --muted: #1E1E22;
  --muted-foreground: #A1A1AA;
  
  /* 边框 */
  --border: #27272A;
  --ring: #0052FF;
  
  /* 强调色 (保持不变) */
  --accent: #0052FF;
  --accent-secondary: #4D7CFF;
  --accent-foreground: #FFFFFF;
  
  /* 交易色 (保持不变) */
  --bull: #22C55E;
  --bull-muted: rgba(34, 197, 94, 0.15);
  --bear: #EF4444;
  --bear-muted: rgba(239, 68, 68, 0.15);
  --neutral: #71717A;
  
  /* 状态色 */
  --success: #22C55E;
  --warning: #F59E0B;
  --error: #EF4444;
  --info: #3B82F6;
}
```

### 标志性渐变

```css
/* 主渐变 - 用于按钮、强调元素 */
.gradient-primary {
  background: linear-gradient(to right, #0052FF, #4D7CFF);
}

/* 斜向渐变 - 用于卡片边框 */
.gradient-diagonal {
  background: linear-gradient(135deg, #0052FF, #4D7CFF);
}

/* 渐变文字 */
.gradient-text {
  background: linear-gradient(to right, #0052FF, #4D7CFF);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

/* 信号渐变 */
.gradient-bull {
  background: linear-gradient(to right, #16A34A, #22C55E);
}

.gradient-bear {
  background: linear-gradient(to right, #DC2626, #EF4444);
}
```

### 阴影系统

```css
/* 浅色主题阴影 */
--shadow-sm: 0 1px 3px rgba(0, 0, 0, 0.06);
--shadow-md: 0 4px 6px rgba(0, 0, 0, 0.07);
--shadow-lg: 0 10px 15px rgba(0, 0, 0, 0.08);
--shadow-xl: 0 20px 25px rgba(0, 0, 0, 0.1);
--shadow-accent: 0 4px 14px rgba(0, 82, 255, 0.25);
--shadow-accent-lg: 0 8px 24px rgba(0, 82, 255, 0.35);

/* 深色主题阴影 */
:root.dark {
  --shadow-sm: 0 1px 3px rgba(0, 0, 0, 0.2);
  --shadow-md: 0 4px 6px rgba(0, 0, 0, 0.25);
  --shadow-lg: 0 10px 15px rgba(0, 0, 0, 0.3);
  --shadow-xl: 0 20px 25px rgba(0, 0, 0, 0.35);
  --shadow-accent: 0 4px 14px rgba(0, 82, 255, 0.3);
}
```

---

## 排版系统

### 字体配对

```css
/* 显示字体 - 标题、品牌 */
--font-display: "Calistoga", Georgia, serif;

/* UI 字体 - 正文、界面 */
--font-body: "Inter", system-ui, sans-serif;

/* 等宽字体 - 数据、代码、标签 */
--font-mono: "JetBrains Mono", "SF Mono", monospace;
```

### 字体大小规范

| 用途 | 尺寸 | 字体 | 粗细 | 字距 |
|:-----|:-----|:-----|:-----|:-----|
| 主标题 (H1) | 3.25rem (52px) | Calistoga | Normal | -0.02em |
| 章节标题 (H2) | 2.25rem (36px) | Calistoga | Normal | -0.01em |
| 卡片标题 (H3) | 1.25rem (20px) | Inter | Semibold | -0.01em |
| 正文大 | 1.125rem (18px) | Inter | Normal | Normal |
| 正文 | 1rem (16px) | Inter | Normal | Normal |
| 辅助文字 | 0.875rem (14px) | Inter | Normal | Normal |
| 标签 | 0.75rem (12px) | JetBrains Mono | Normal | 0.1em |
| 数据 (价格/指标) | 1.125rem-1.5rem | JetBrains Mono | Medium | Normal |

### 数据展示字体

交易数据使用等宽字体，确保数字对齐和变化时的视觉稳定：

```css
.data-value {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
}
```

---

## 间距与布局

### 间距单位

基于 4px 网格系统：

| Token | 值 | 用途 |
|:------|:---|:-----|
| `space-1` | 4px | 微小间距 |
| `space-2` | 8px | 紧凑元素间距 |
| `space-3` | 12px | 组件内部间距 |
| `space-4` | 16px | 标准间距 |
| `space-5` | 20px | 中等间距 |
| `space-6` | 24px | 卡片内边距 |
| `space-8` | 32px | 区块间距 |
| `space-10` | 40px | 章节间距 |
| `space-12` | 48px | 大区块间距 |

### 布局容器

```css
/* 最大内容宽度 */
--container-max: 1280px;

/* 侧边距 */
--container-padding-mobile: 16px;
--container-padding-desktop: 24px;

/* 栅格间距 */
--grid-gap: 24px;
--grid-gap-sm: 16px;
```

### 典型布局

**交易界面主布局：**
```
┌─────────────────────────────────────────────────────────────┐
│  Header (固定高度 64px)                                      │
├───────────────────────────────────────┬─────────────────────┤
│                                       │                     │
│  图表区域                              │  信号面板            │
│  (flex-grow)                          │  (固定宽度 360px)    │
│                                       │                     │
│                                       │                     │
├───────────────────────────────────────┴─────────────────────┤
│  底部指标栏 (可选)                                            │
└─────────────────────────────────────────────────────────────┘
```

**栅格比例：**
- 主内容区: `2fr` / 侧边栏: `1fr`
- 或固定侧边栏: `calc(100% - 360px)` / `360px`

### 圆角规范

| Token | 值 | 用途 |
|:------|:---|:-----|
| `radius-sm` | 6px | 小元素、徽章 |
| `radius-md` | 8px | 按钮、输入框 |
| `radius-lg` | 12px | 卡片 |
| `radius-xl` | 16px | 大卡片、模态框 |
| `radius-full` | 9999px | 药丸形、圆形 |

---

## 组件规范

### 按钮 (Buttons)

#### 主按钮 (Primary)

```css
.btn-primary {
  background: linear-gradient(to right, var(--accent), var(--accent-secondary));
  color: var(--accent-foreground);
  font-weight: 500;
  padding: 12px 24px;
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-sm);
  transition: all 200ms ease-out;
}

.btn-primary:hover {
  transform: translateY(-1px);
  box-shadow: var(--shadow-accent);
  filter: brightness(1.05);
}

.btn-primary:active {
  transform: scale(0.98);
}
```

#### 信号按钮 (Signal Actions)

```css
.btn-call {
  background: linear-gradient(to right, #16A34A, #22C55E);
  color: white;
}

.btn-put {
  background: linear-gradient(to right, #DC2626, #EF4444);
  color: white;
}
```

#### 次级按钮 (Secondary)

```css
.btn-secondary {
  background: transparent;
  border: 1px solid var(--border);
  color: var(--foreground);
}

.btn-secondary:hover {
  background: var(--muted);
  border-color: var(--accent);
}
```

### 卡片 (Cards)

#### 标准卡片

```css
.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: var(--space-6);
  box-shadow: var(--shadow-md);
}

.card:hover {
  box-shadow: var(--shadow-lg);
}
```

#### 信号卡片

```css
.signal-card {
  background: var(--card);
  border-radius: var(--radius-lg);
  overflow: hidden;
}

.signal-card--bullish {
  border-left: 4px solid var(--bull);
}

.signal-card--bearish {
  border-left: 4px solid var(--bear);
}

.signal-card--neutral {
  border-left: 4px solid var(--neutral);
}
```

#### 特色卡片（渐变边框）

```css
.card-featured {
  position: relative;
  padding: 2px;
  background: linear-gradient(135deg, var(--accent), var(--accent-secondary));
  border-radius: var(--radius-lg);
}

.card-featured__inner {
  background: var(--card);
  border-radius: calc(var(--radius-lg) - 2px);
  padding: var(--space-6);
}
```

### 数据展示 (Data Display)

#### 指标卡片

```css
.metric-card {
  background: var(--muted);
  border-radius: var(--radius-md);
  padding: var(--space-4);
}

.metric-card__label {
  font-size: 0.75rem;
  color: var(--muted-foreground);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  margin-bottom: var(--space-1);
}

.metric-card__value {
  font-family: var(--font-mono);
  font-size: 1.25rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.metric-card__value--bull {
  color: var(--bull);
}

.metric-card__value--bear {
  color: var(--bear);
}
```

#### 实时价格

```css
.price-display {
  font-family: var(--font-mono);
  font-size: 1.5rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.price-display--rising {
  color: var(--bull);
}

.price-display--falling {
  color: var(--bear);
}
```

### 徽章 (Badges)

#### 状态徽章

```css
.badge {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-3);
  border-radius: var(--radius-full);
  font-size: 0.75rem;
  font-weight: 500;
}

.badge--accent {
  background: rgba(0, 82, 255, 0.1);
  color: var(--accent);
  border: 1px solid rgba(0, 82, 255, 0.2);
}

.badge--success {
  background: var(--bull-muted);
  color: var(--bull);
}

.badge--danger {
  background: var(--bear-muted);
  color: var(--bear);
}
```

#### 带脉冲指示器的徽章

```css
.badge--live {
  position: relative;
}

.badge--live::before {
  content: '';
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--bull);
  animation: pulse 2s infinite;
}

@keyframes pulse {
  0%, 100% { 
    transform: scale(1);
    opacity: 1;
  }
  50% { 
    transform: scale(1.3);
    opacity: 0.7;
  }
}
```

### 章节标签

```css
.section-label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-5);
  border-radius: var(--radius-full);
  background: rgba(0, 82, 255, 0.05);
  border: 1px solid rgba(0, 82, 255, 0.2);
}

.section-label__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
}

.section-label__text {
  font-family: var(--font-mono);
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.15em;
  color: var(--accent);
}
```

---

## 动效系统

### 设计原则

- **流畅自然** — 所有动画使用 ease-out 曲线
- **目的明确** — 动画增强理解，不分散注意力
- **性能优先** — 仅动画 transform 和 opacity

### 过渡默认值

```css
/* 快速交互 */
--transition-fast: 150ms ease-out;

/* 标准交互 */
--transition-base: 200ms ease-out;

/* 入场动画 */
--transition-slow: 300ms ease-out;

/* 缓动曲线 */
--ease-out: cubic-bezier(0.16, 1, 0.3, 1);
```

### 入场动画 (Framer Motion)

```typescript
// 缓动曲线
const easeOut = [0.16, 1, 0.3, 1] as const;

// 淡入上移
const fadeInUp = {
  hidden: { opacity: 0, y: 20 },
  visible: { 
    opacity: 1, 
    y: 0, 
    transition: { duration: 0.5, ease: easeOut } 
  }
};

// 淡入
const fadeIn = {
  hidden: { opacity: 0 },
  visible: { 
    opacity: 1, 
    transition: { duration: 0.4, ease: easeOut } 
  }
};

// 交错出现
const stagger = {
  hidden: {},
  visible: { 
    transition: { 
      staggerChildren: 0.1,
      delayChildren: 0.1 
    } 
  }
};

// 缩放弹出
const scaleIn = {
  hidden: { opacity: 0, scale: 0.95 },
  visible: { 
    opacity: 1, 
    scale: 1,
    transition: { duration: 0.3, ease: easeOut }
  }
};
```

### 实时数据动画

```css
/* 数值变化闪烁 */
.value-flash--up {
  animation: flash-green 0.5s ease-out;
}

.value-flash--down {
  animation: flash-red 0.5s ease-out;
}

@keyframes flash-green {
  0% { background-color: rgba(34, 197, 94, 0.3); }
  100% { background-color: transparent; }
}

@keyframes flash-red {
  0% { background-color: rgba(239, 68, 68, 0.3); }
  100% { background-color: transparent; }
}

/* 连接状态脉冲 */
.pulse-indicator {
  animation: pulse-ring 2s infinite;
}

@keyframes pulse-ring {
  0% { 
    box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.4);
  }
  70% { 
    box-shadow: 0 0 0 10px rgba(34, 197, 94, 0);
  }
  100% { 
    box-shadow: 0 0 0 0 rgba(34, 197, 94, 0);
  }
}
```

### 悬停效果

```css
/* 卡片悬停 */
.card-hover {
  transition: transform var(--transition-base), 
              box-shadow var(--transition-base);
}

.card-hover:hover {
  transform: translateY(-2px);
  box-shadow: var(--shadow-lg);
}

/* 按钮悬停 */
.btn-hover {
  transition: transform var(--transition-fast),
              box-shadow var(--transition-fast),
              filter var(--transition-fast);
}

.btn-hover:hover {
  transform: translateY(-1px);
  filter: brightness(1.05);
}

.btn-hover:active {
  transform: scale(0.98);
}
```

---

## 响应式策略

### 断点定义

```css
/* Tailwind 默认断点 */
--breakpoint-sm: 640px;   /* 大手机/小平板 */
--breakpoint-md: 768px;   /* 平板 */
--breakpoint-lg: 1024px;  /* 小桌面 */
--breakpoint-xl: 1280px;  /* 桌面 */
--breakpoint-2xl: 1536px; /* 大桌面 */
```

### 布局策略

#### 移动端 (< 768px)
- 单列布局
- 信号面板移至图表下方
- 底部固定操作栏
- 简化指标展示

#### 平板端 (768px - 1024px)
- 可选侧边栏或底部面板
- 图表占据主要空间
- 压缩的指标卡片

#### 桌面端 (> 1024px)
- 双列/三列布局
- 完整的侧边信号面板
- 扩展的指标展示

### 关键适配

```css
/* 移动端隐藏非关键元素 */
.hide-mobile {
  display: none;
}

@media (min-width: 768px) {
  .hide-mobile {
    display: block;
  }
}

/* 移动端全宽按钮 */
.btn-responsive {
  width: 100%;
}

@media (min-width: 640px) {
  .btn-responsive {
    width: auto;
  }
}

/* 字体大小响应式 */
.text-responsive-lg {
  font-size: 1.5rem;
}

@media (min-width: 1024px) {
  .text-responsive-lg {
    font-size: 2rem;
  }
}
```

---

## 无障碍设计

### 色彩对比

- 正文文字对比度 ≥ 4.5:1
- 大标题对比度 ≥ 3:1
- 交互元素对比度 ≥ 3:1

### 焦点状态

```css
/* 可见焦点环 */
.focus-ring:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--background),
              0 0 0 4px var(--ring);
}

/* 按钮焦点 */
.btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--background),
              0 0 0 4px var(--accent);
}
```

### 触摸目标

- 最小点击区域: 44px × 44px
- 主要 CTA 按钮高度: 48px-56px
- 元素间距至少 8px

### 动画偏好

```css
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
```

### 屏幕阅读器

- 为图标添加 `aria-label`
- 实时数据使用 `aria-live="polite"`
- 信号状态变化使用 `aria-live="assertive"`

---

## 实施指南

### Tailwind 配置

```javascript
// tailwind.config.js
module.exports = {
  darkMode: 'class',
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      colors: {
        background: 'var(--background)',
        foreground: 'var(--foreground)',
        card: 'var(--card)',
        'card-foreground': 'var(--card-foreground)',
        muted: 'var(--muted)',
        'muted-foreground': 'var(--muted-foreground)',
        border: 'var(--border)',
        ring: 'var(--ring)',
        accent: {
          DEFAULT: 'var(--accent)',
          secondary: 'var(--accent-secondary)',
          foreground: 'var(--accent-foreground)',
        },
        bull: {
          DEFAULT: 'var(--bull)',
          muted: 'var(--bull-muted)',
        },
        bear: {
          DEFAULT: 'var(--bear)',
          muted: 'var(--bear-muted)',
        },
        neutral: 'var(--neutral)',
      },
      fontFamily: {
        display: ['Calistoga', 'Georgia', 'serif'],
        body: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'SF Mono', 'monospace'],
      },
      borderRadius: {
        sm: '6px',
        md: '8px',
        lg: '12px',
        xl: '16px',
      },
      boxShadow: {
        sm: 'var(--shadow-sm)',
        md: 'var(--shadow-md)',
        lg: 'var(--shadow-lg)',
        xl: 'var(--shadow-xl)',
        accent: 'var(--shadow-accent)',
        'accent-lg': 'var(--shadow-accent-lg)',
      },
    },
  },
  plugins: [],
};
```

### CSS 变量注入

```css
/* globals.css */
@tailwind base;
@tailwind components;
@tailwind utilities;

@layer base {
  :root {
    /* 浅色主题变量 */
    --background: #FAFAFA;
    --foreground: #0F172A;
    --card: #FFFFFF;
    --card-foreground: #0F172A;
    --muted: #F1F5F9;
    --muted-foreground: #64748B;
    --border: #E2E8F0;
    --ring: #0052FF;
    --accent: #0052FF;
    --accent-secondary: #4D7CFF;
    --accent-foreground: #FFFFFF;
    --bull: #22C55E;
    --bull-muted: rgba(34, 197, 94, 0.1);
    --bear: #EF4444;
    --bear-muted: rgba(239, 68, 68, 0.1);
    --neutral: #64748B;
    
    /* 阴影 */
    --shadow-sm: 0 1px 3px rgba(0, 0, 0, 0.06);
    --shadow-md: 0 4px 6px rgba(0, 0, 0, 0.07);
    --shadow-lg: 0 10px 15px rgba(0, 0, 0, 0.08);
    --shadow-xl: 0 20px 25px rgba(0, 0, 0, 0.1);
    --shadow-accent: 0 4px 14px rgba(0, 82, 255, 0.25);
    --shadow-accent-lg: 0 8px 24px rgba(0, 82, 255, 0.35);
  }

  .dark {
    --background: #0A0A0B;
    --foreground: #FAFAFA;
    --card: #121214;
    --card-foreground: #FAFAFA;
    --muted: #1E1E22;
    --muted-foreground: #A1A1AA;
    --border: #27272A;
    --bull-muted: rgba(34, 197, 94, 0.15);
    --bear-muted: rgba(239, 68, 68, 0.15);
    --neutral: #71717A;
    
    --shadow-sm: 0 1px 3px rgba(0, 0, 0, 0.2);
    --shadow-md: 0 4px 6px rgba(0, 0, 0, 0.25);
    --shadow-lg: 0 10px 15px rgba(0, 0, 0, 0.3);
    --shadow-xl: 0 20px 25px rgba(0, 0, 0, 0.35);
    --shadow-accent: 0 4px 14px rgba(0, 82, 255, 0.3);
  }
}
```

### 字体加载

```html
<!-- 在 layout.tsx 或 _document.tsx 中 -->
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Calistoga&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
```

### 组件工具函数

```typescript
// lib/utils.ts
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
```

---

## 文件结构建议

```
apps/web/src/
├── styles/
│   └── globals.css          # CSS 变量 + Tailwind
├── lib/
│   └── utils.ts             # cn() 等工具函数
├── components/
│   ├── ui/                  # 基础 UI 组件
│   │   ├── Button.tsx
│   │   ├── Card.tsx
│   │   ├── Badge.tsx
│   │   ├── Input.tsx
│   │   └── index.ts
│   ├── layout/              # 布局组件
│   │   ├── Header.tsx
│   │   ├── Sidebar.tsx
│   │   └── Container.tsx
│   ├── trading/             # 交易相关组件
│   │   ├── SignalCard.tsx
│   │   ├── PriceDisplay.tsx
│   │   ├── MetricCard.tsx
│   │   └── ChartContainer.tsx
│   └── common/              # 通用组件
│       ├── SectionLabel.tsx
│       └── ConnectionStatus.tsx
└── hooks/
    └── useTheme.ts          # 主题切换
```

---

## 版本记录

| 版本 | 日期 | 变更 |
|:-----|:-----|:-----|
| 1.0.0 | 2025-01-10 | 初始版本，基于极简现代设计系统 |

---

## 参考资源

- [Tailwind CSS 文档](https://tailwindcss.com/docs)
- [Framer Motion](https://www.framer.com/motion/)
- [Radix UI](https://www.radix-ui.com/) - 无障碍组件基础
- [TradingView 图表](https://www.tradingview.com/lightweight-charts/)
