'use client';

/** 报告库 — reports/ 下全部 markdown 的列表与渲染。 */
import React from 'react';
import { Md, NG_API, useNgFetch } from './ui';

export default function ReportsView() {
  const { data, err } = useNgFetch<{ reports: string[] }>('/api/reports');
  const [selected, setSelected] = React.useState<string | null>(null);
  const [md, setMd] = React.useState<string>('');

  React.useEffect(() => {
    if (!selected) return;
    fetch(`${NG_API}/api/reports/${selected}`)
      .then((r) => r.json())
      .then((d) => setMd(d.markdown || ''))
      .catch(() => setMd('(读取失败)'));
  }, [selected]);

  if (err) return <div className="text-red-400 text-sm">newguess API 不可达: {err}</div>;
  if (!data) return <div className="text-gray-500 text-sm">加载中…</div>;
  return (
    <div className="flex gap-4">
      <div className="w-64 shrink-0">
        {data.reports.map((name) => (
          <button
            key={name}
            onClick={() => setSelected(name)}
            className={`block w-full text-left px-2 py-1.5 rounded text-xs font-mono mb-1 ${
              selected === name
                ? 'bg-blue-900/60 text-blue-200'
                : 'bg-gray-900 text-gray-400 hover:bg-gray-800'
            }`}
          >
            {name}
          </button>
        ))}
        {data.reports.length === 0 && (
          <div className="text-gray-600 text-sm">reports/ 为空</div>
        )}
      </div>
      <div className="flex-1 min-w-0 border-l border-gray-800 pl-4">
        {selected ? <Md text={md} /> : (
          <div className="text-gray-600 text-sm">← 选择报告查看</div>
        )}
      </div>
    </div>
  );
}
