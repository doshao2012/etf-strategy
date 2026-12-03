'use client';

import { useMemo, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import {
  Bar, Cell, CartesianGrid, ComposedChart, Line, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import type { NationalTeamFlow } from '@/lib/api';

// 元 → 亿元，带符号。这里刻意不省略小数位：日常的 ±3 亿也要看得出来，
// 不然图上"今天没动静"和"今天小幅赎回"会长得一样。
function yi(v: number | null | undefined, digits = 1) {
  if (v === null || v === undefined) return '—';
  const x = v / 1e8;
  const abs = Math.abs(x);
  const body = abs >= 1000 ? abs.toFixed(0) : abs.toFixed(digits);
  return `${x > 0 ? '+' : x < 0 ? '-' : ''}${body}`;
}

function netCls(v: number | null | undefined) {
  if (v === null || v === undefined) return 'text-slate-400';
  return v > 0 ? 'text-red-500' : v < 0 ? 'text-emerald-600' : 'text-slate-500';
}

// YYYYMMDD → MM-DD
function md(d: string | null | undefined) {
  if (!d || d.length !== 8) return '—';
  return `${d.slice(4, 6)}-${d.slice(6, 8)}`;
}

// YYYYMMDD → YYYY-MM（X 轴刻度用）
function ym(d: string) {
  return `${d.slice(0, 4)}-${d.slice(4, 6)}`;
}

type Range = 'all' | '1y' | '3m';

const RANGE_LABEL: Record<Range, string> = { all: '全部', '1y': '近1年', '3m': '近3月' };
const RANGE_DAYS: Record<Range, number> = { all: 99999, '1y': 244, '3m': 60 };

// 柱状图的纵轴上限（亿元）。不截断的话，最大值 1018 亿、最小值 -1563 亿会把
// 日常 ±50 亿压成一条线，阈值线和柱子穿没穿过根本分不出来。超出部分照样被
// Tooltip 读到真实值，只是画不下——宁可"爆表"也不牺牲日常波动的可读性。
const Y_CAP = 500;

export default function NationalTeamFlowChart({ flow }: { flow: NationalTeamFlow }) {
  const [range, setRange] = useState<Range>('all');
  const { series, threshold, stats, asOf, coverage } = flow;

  // 图表只吃亿元，避免轴刻度出现 10 位数
  const view = useMemo(() => {
    const cut = series.slice(-RANGE_DAYS[range]);
    return cut.map((p) => ({
      date: p.date,
      net: +(p.net / 1e8).toFixed(2),
      cum: +(p.cum / 1e8).toFixed(1),
      cover: p.cover,
    }));
  }, [series, range]);

  // 每个月取第一根做刻度：705 个点全标会糊成一片；按季度抽一格正好 12 个标签。
  const ticks = useMemo(() => {
    const out: string[] = [];
    let last = '';
    for (const p of view) {
      const m = p.date.slice(0, 6);
      if (m !== last) {
        out.push(p.date);
        last = m;
      }
    }
    return out.filter((_, i) => i % 3 === 0);
  }, [view]);

  const thYi = threshold / 1e8;
  const active = stats.todayActive;
  const hasData = view.length > 0;
  const clipped = view.some((p) => Math.abs(p.net) > Y_CAP);

  const tip = ({ active: on, payload }: { active?: boolean; payload?: any[] }) => {
    if (!on || !payload || !payload.length) return null;
    const p = payload[0].payload as { date: string; net: number; cum: number; cover: number };
    return (
      <div className="rounded-md bg-white/95 px-2 py-1.5 shadow-md ring-1 ring-slate-200 text-[10px]">
        <p className="font-medium text-slate-600 mb-0.5">{md(p.date)}</p>
        <p className={netCls(p.net)}>
          当日净申购{' '}
          <span className="font-bold tabular-nums">
            {p.net > 0 ? '+' : ''}
            {p.net.toFixed(1)} 亿
          </span>
        </p>
        <p className="text-blue-500">
          累计{' '}
          <span className="font-bold tabular-nums">
            {p.cum > 0 ? '+' : ''}
            {p.cum.toFixed(0)} 亿
          </span>
        </p>
        <p className="text-slate-400">{p.cover} 只有份额变动</p>
      </div>
    );
  };

  return (
    <Card className="mb-3 mx-1 bg-white border border-slate-200 shadow-sm">
      <CardContent className="p-3">
        {/* 标题行 */}
        <div className="flex items-center flex-wrap gap-x-2 gap-y-1 mb-2">
          <span className="text-sm font-semibold text-slate-700">一级市场资金总额</span>
          <span className="text-[10px] text-slate-400">
            {coverage.symbols} 只宽基 ETF 份额变动 × 收盘价，按日合计
          </span>
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
              active ? 'bg-red-500 text-white' : 'bg-slate-100 text-slate-500'
            }`}
          >
            {active ? '国家队在干活' : '常态'}
          </span>
          <div className="ml-auto flex items-center gap-1">
            {(Object.keys(RANGE_LABEL) as Range[]).map((r) => (
              <button
                key={r}
                onClick={() => setRange(r)}
                className={`px-1.5 py-0.5 rounded text-[10px] transition-colors ${
                  range === r ? 'bg-slate-700 text-white' : 'text-slate-400 hover:bg-slate-100'
                }`}
              >
                {RANGE_LABEL[r]}
              </button>
            ))}
          </div>
        </div>

        {/* 四个数：最新一日 / 阈值 / 近20日 / 2024 以来累计 */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-2">
          <div className="rounded-lg bg-slate-50 px-2.5 py-1.5">
            <p className="text-[9px] text-slate-400 mb-0.5">最新一日 · {md(asOf)}</p>
            <p className={`text-base font-bold tabular-nums ${netCls(stats.todayNet)}`}>
              {yi(stats.todayNet)} 亿
            </p>
          </div>
          <div className="rounded-lg bg-slate-50 px-2.5 py-1.5">
            <p className="text-[9px] text-slate-400 mb-0.5">干活阈值</p>
            <p className="text-base font-bold tabular-nums text-slate-700">{thYi.toFixed(0)} 亿</p>
            <p className="text-[9px] text-slate-400 tabular-nums">
              历史触发 {stats.activeDays} 天
              {stats.activeRate != null ? ` · ${(stats.activeRate * 100).toFixed(0)}%` : ''}
            </p>
          </div>
          <div className="rounded-lg bg-slate-50 px-2.5 py-1.5">
            <p className="text-[9px] text-slate-400 mb-0.5">近 20 个交易日</p>
            <p className="text-base font-bold tabular-nums text-slate-700">
              {stats.active20} <span className="text-[10px] font-normal text-slate-400">天触发</span>
            </p>
            <p className="text-[9px] text-slate-400 tabular-nums">
              {stats.streak > 1
                ? `已连续 ${stats.streak} 天`
                : stats.lastActive
                  ? `上次 ${md(stats.lastActive)}`
                  : '—'}
            </p>
          </div>
          <div className="rounded-lg bg-slate-50 px-2.5 py-1.5">
            <p className="text-[9px] text-slate-400 mb-0.5">2024 以来累计净申赎（全部资金）</p>
            <p className={`text-base font-bold tabular-nums ${netCls(stats.cum)}`}>
              {yi(stats.cum, 0)} 亿
            </p>
          </div>
        </div>

        {/* 上：每日净申购柱（左轴 ±500 亿）；下：累计净申赎线。两个量纲差一个数量级，
            共用一根轴的话柱子会被压成一条线，所以拆成上下两张、x 轴对齐。 */}
        {hasData ? (
          <>
            <div className="h-[148px]">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={view} barCategoryGap={0} margin={{ top: 6, right: 4, bottom: 0, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="date" hide />
                  <YAxis
                    domain={[-Y_CAP, Y_CAP]}
                    allowDataOverflow
                    tick={{ fontSize: 9, fill: '#94a3b8' }}
                    tickFormatter={(v: number) => `${v}`}
                    axisLine={false}
                    tickLine={false}
                    width={40}
                  />
                  <Tooltip cursor={{ fill: 'rgba(148,163,184,0.12)' }} content={tip} />
                  <ReferenceLine y={thYi} stroke="#dc2626" strokeDasharray="4 3" strokeOpacity={0.65} />
                  <ReferenceLine y={0} stroke="#cbd5e1" />
                  <Bar dataKey="net" isAnimationActive={false}>
                    {view.map((p, i) => (
                      <Cell key={i} fill={p.net >= 0 ? '#ef4444' : '#10b981'} />
                    ))}
                  </Bar>
                </ComposedChart>
              </ResponsiveContainer>
            </div>

            {/* 累计：单独一条带子，只保留零轴、不做刻度。不填充面积——
                cum 全为负时 baseValue=0 会把整块区域填成实心，反而看不出曲线。 */}
            <div className="h-[70px] mt-0.5">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={view} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                  <XAxis
                    dataKey="date"
                    ticks={ticks}
                    tickFormatter={ym}
                    tick={{ fontSize: 9, fill: '#94a3b8' }}
                    axisLine={{ stroke: '#e2e8f0' }}
                    tickLine={false}
                    interval="preserveStartEnd"
                  />
                  <YAxis
                    tick={false}
                    axisLine={false}
                    tickLine={false}
                    width={40}
                    domain={['dataMin', 'dataMax']}
                  />
                  <Tooltip content={() => null} />
                  <ReferenceLine y={0} stroke="#cbd5e1" strokeDasharray="3 3" />
                  <Line
                    type="monotone"
                    dataKey="cum"
                    stroke="#3b82f6"
                    strokeWidth={1.5}
                    dot={false}
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </>
        ) : (
          <div className="h-[120px] flex items-center justify-center text-xs text-slate-400">
            历史份额回补中，稍后刷新即可（首次约需 1 分钟）
          </div>
        )}

        {/* 图例 + 口径 */}
        <div className="flex items-center flex-wrap gap-x-3 gap-y-1 mt-1 text-[9px] text-slate-400">
          <span className="flex items-center gap-1">
            <span className="inline-block w-2 h-2 rounded-sm bg-red-500" />
            净申购
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block w-2 h-2 rounded-sm bg-emerald-500" />
            净赎回
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block w-3 h-[2px] bg-blue-500" />
            累计净申赎（下方）
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block w-3 border-t border-dashed border-red-500" />
            阈值 {thYi.toFixed(0)} 亿
          </span>
          {clipped && <span className="text-slate-400">纵轴截断 ±{Y_CAP} 亿，极端日看提示</span>}
          <span className="ml-auto tabular-nums">
            份额 T+1 披露 · 截至 {md(coverage.last)} · {coverage.days} 个交易日
          </span>
        </div>
        <p className="mt-1 text-[9px] leading-relaxed text-slate-400">
          阈值 {thYi.toFixed(0)} 亿 ≈ 历史 90 分位（一年约 24 天）：宽基 ETF 每天套利、做市的申赎本就有几十亿，
          阈值定低了等于天天&ldquo;在干活&rdquo;。曲线只统计一级市场申赎，不含二级市场直接买入；
          2024-10 起纳入 4 只中证A500ETF，之前是 14 只，跨期比较时留意口径变化。
        </p>
      </CardContent>
    </Card>
  );
}
