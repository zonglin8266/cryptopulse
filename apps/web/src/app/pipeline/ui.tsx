'use client';

/** 验证流水线共享 UI — 红线实现处 (docs/FRONTEND_MINING_REFACTOR.md 第二节):
 *  胜率必须带 n 与 Wilson 区间; q 值徽章分级; 绿色只给前向账本"晋级"。 */
import React from 'react';

export const NG_API =
  process.env.NEXT_PUBLIC_NG_API || 'http://127.0.0.1:8787';

export function useNgFetch<T>(path: string, intervalMs = 0) {
  const [data, setData] = React.useState<T | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  React.useEffect(() => {
    let alive = true;
    const load = () =>
      fetch(`${NG_API}${path}`)
        .then((r) => r.json())
        .then((d) => alive && (setData(d), setErr(null)))
        .catch((e) => alive && setErr(String(e)));
    load();
    const t = intervalMs > 0 ? setInterval(load, intervalMs) : null;
    return () => {
      alive = false;
      if (t) clearInterval(t);
    };
  }, [path, intervalMs]);
  return { data, err };
}

/** q 值徽章: <0.10 绿(过线) / <0.30 黄 / 其余灰 */
export function QBadge({ q }: { q: number }) {
  const cls =
    q < 0.1
      ? 'bg-green-900/60 text-green-300 border-green-700'
      : q < 0.3
        ? 'bg-yellow-900/50 text-yellow-300 border-yellow-700'
        : 'bg-gray-800 text-gray-400 border-gray-700';
  return (
    <span className={`px-1.5 py-0.5 rounded border text-xs font-mono ${cls}`}>
      q={q >= 0.999 ? '1.00' : q.toFixed(3)}
    </span>
  );
}

/** 胜率单元格: 强制同时展示 n 与 Wilson 下界 (红线 1) */
export function WilsonCell({
  wr,
  n,
  lb,
}: {
  wr: number;
  n: number;
  lb?: number;
}) {
  return (
    <span className="font-mono">
      {(wr * 100).toFixed(1)}%
      <span className="text-gray-500 text-xs ml-1">
        n={n}
        {lb !== undefined && ` LB${(lb * 100).toFixed(0)}%`}
      </span>
    </span>
  );
}

/** 判定徽章: 绿色只允许"晋级" (红线 4); "试点"为蓝 (实盘小额, 5场滚动回炉守护) */
export function VerdictBadge({ v }: { v: string }) {
  const cls =
    v === '晋级'
      ? 'bg-green-800 text-green-200'
      : v === '淘汰'
        ? 'bg-red-900 text-red-300'
        : v === '试点'
          ? 'bg-blue-900/70 text-blue-300'
          : v === '回炉'
            ? 'bg-orange-900/60 text-orange-300'
            : 'bg-gray-800 text-gray-400';
  return <span className={`px-2 py-0.5 rounded text-xs ${cls}`}>{v}</span>;
}

export function Discipline() {
  return (
    <div className="mt-6 text-center text-xs text-gray-600 border-t border-gray-800 pt-3">
      选择只发生在训练窗 · 验证窗与前向只算数 · 前向账本是唯一裁判
    </div>
  );
}

/** 极简 markdown 渲染 (标题/表格/引用/列表/段落), 避免新增依赖 */
export function Md({ text }: { text: string }) {
  const lines = text.split('\n');
  const out: React.ReactNode[] = [];
  let i = 0;
  let key = 0;
  const inline = (s: string) =>
    s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');
  while (i < lines.length) {
    const l = lines[i];
    if (l.startsWith('|') && lines[i + 1]?.match(/^\|[\s\-|]+\|?$/)) {
      const head = l.split('|').slice(1, -1).map((s) => s.trim());
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].startsWith('|')) {
        rows.push(lines[i].split('|').slice(1, -1).map((s) => inline(s.trim())));
        i++;
      }
      out.push(
        <div key={key++} className="overflow-x-auto my-2">
          <table className="text-xs font-mono border-collapse">
            <thead>
              <tr>
                {head.map((h, j) => (
                  <th key={j} className="border border-gray-700 px-2 py-1 text-left bg-gray-900">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((c, ci) => (
                    <td key={ci} className="border border-gray-800 px-2 py-1">
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (l.startsWith('#')) {
      const level = l.match(/^#+/)![0].length;
      const txt = inline(l.replace(/^#+\s*/, ''));
      out.push(
        <div
          key={key++}
          className={
            level <= 2
              ? 'text-lg font-bold mt-4 mb-2 text-gray-100'
              : 'text-sm font-semibold mt-3 mb-1 text-gray-200'
          }
        >
          {txt}
        </div>,
      );
    } else if (l.startsWith('>')) {
      out.push(
        <div key={key++} className="border-l-2 border-yellow-700 pl-3 text-xs text-yellow-200/80 my-1">
          {inline(l.replace(/^>\s?/, ''))}
        </div>,
      );
    } else if (l.match(/^[-*]\s/)) {
      out.push(
        <div key={key++} className="text-sm text-gray-300 ml-4">
          • {inline(l.replace(/^[-*]\s/, ''))}
        </div>,
      );
    } else if (l.trim()) {
      out.push(
        <p key={key++} className="text-sm text-gray-300 my-1">
          {inline(l)}
        </p>,
      );
    }
    i++;
  }
  return <div>{out}</div>;
}
