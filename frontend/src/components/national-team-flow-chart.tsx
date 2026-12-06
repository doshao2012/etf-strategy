'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import {
  Bar, Cell, CartesianGrid, ComposedChart, Line, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import type { FlowDir, NationalTeamFlow } from '@/lib/api';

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

// 指数线颜色：刻意避开资金曲线的蓝（#3b82f6）和柱子的红绿，
// 三条线同屏时能一眼分清哪条是钱、哪条是价格
const IDX_COLOR: Record<string, string> = {
  '399006': '#f59e0b',   // 创业板指
  '000985': '#8b5cf6',   // 万得全A
};
const idxColor = (c: string) => IDX_COLOR[c] ?? '#0ea5e9';

type Range = 'all' | '1y' | '3m';

const RANGE_LABEL: Record<Range, string> = { all: '全部', '1y': '近1年', '3m': '近3月' };
const RANGE_DAYS: Record<Range, number> = { all: 99999, '1y': 244, '3m': 60 };

// 柱状图的纵轴上限（亿元）。不截断的话，最大值 1018 亿、最小值 -1393 亿会把
// 日常 ±50 亿压成一条线，阈值线和柱子穿没穿过根本分不出来。超出部分照样被
// Tooltip 读到真实值，只是画不下——宁可"爆表"也不牺牲日常波动的可读性。
const Y_CAP = 500;

// 方向标签：买卖双向，两个方向用不同颜色，跟柱子的红绿一致
function dirLabel(dir: FlowDir | null) {
  if (dir === 'buy') return { text: '买入', cls: 'bg-red-500 text-white' };
  if (dir === 'sell') return { text: '卖出', cls: 'bg-emerald-600 text-white' };
  return { text: '未达阈值', cls: 'bg-slate-100 text-slate-500' };
}

export default function NationalTeamFlowChart({ flow }: { flow: NationalTeamFlow }) {
  const [range, setRange] = useState<Range>('all');
  const { series, threshold, stats, asOf, coverage, pending } = flow;

  // 对照指数：可选叠加，默认开创业板指（跟持仓直接对照）
  const idxNames = flow.indices?.names ?? {};
  const idxSeries = flow.indices?.series ?? [];
  const idxCodes = Object.keys(idxNames);
  const [idxShow, setIdxShow] = useState<Record<string, boolean>>({ '399006': true });
  const shownIdx = idxCodes.filter((c) => idxShow[c]);

  // 图表只吃亿元，避免轴刻度出现 10 位数。指数按**区间首个值**归一化到 100——
  // 2354 点的创业板指和 ±8000 亿的累计曲线硬放一根轴上，必然有一个被压平。
  // 归一化后右侧刻度就是"相对区间起点涨了多少"，这才是要和资金进出对照的量。
  const view = useMemo(() => {
    const cut = series.slice(-RANGE_DAYS[range]);
    const dates = cut.map((p) => p.date);
    const norm: Record<string, (number | null)[]> = {};
    const raw: Record<string, (number | null)[]> = {};
    for (const code of Object.keys(flow.indices?.names ?? {})) {
      const vals: (number | null)[] = [];
      let i = 0;
      let carry: number | null = null;
      for (const d of dates) {
        // 指数每天都有，资金曲线只含有完整份额的日子，所以按日期前值填充
        while (i < idxSeries.length && String(idxSeries[i].date) <= d) {
          const v = idxSeries[i][code];
          if (typeof v === 'number') carry = v;
          i++;
        }
        vals.push(carry);
      }
      const base = vals.find((v) => v !== null) ?? null;
      raw[code] = vals;
      norm[code] = vals.map((v) => (v !== null && base ? +((v / base) * 100).toFixed(2) : null));
    }
    return cut.map((p, i) => {
      const row: Record<string, any> = {
        date: p.date,
        net: +(p.net / 1e8).toFixed(2),
        cum: +(p.cum / 1e8).toFixed(1),
        cover: p.cover,
      };
      for (const code of Object.keys(norm)) {
        row[`i_${code}`] = norm[code][i];
        row[`x_${code}`] = raw[code][i];
      }
      return row;
    });
  }, [series, range, idxSeries, flow.indices]);

  // 右轴范围：所有打开的指数归一化后的合并 min/max，留 12% 余量
  const idxDomain = useMemo<[number, number]>(() => {
    const vals = view
      .flatMap((p) => shownIdx.map((c) => p[`i_${c}`]))
      .filter((v): v is number => typeof v === 'number');
    if (!vals.length) return [80, 120];
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const pad = (hi - lo) * 0.12 || 3;
    return [Math.floor(lo - pad), Math.ceil(hi + pad)];
  }, [view, shownIdx.join(',')]);

  // recharts 自动刻度的间隔会随 domain 抖动（出现过 64/114/164/257 这种
  // 最后一段是 93 的不等距），手动固定「底 / 中 / 顶」三档更好读。
  const idxTicks = useMemo(() => {
    const [lo, hi] = idxDomain;
    return [lo, Math.round((lo + hi) / 2), hi];
  }, [idxDomain]);

  // 打开的指数共用一个右轴：都从 100 起，同轴比较才公平
  // 轴宽：手机 310px、桌面 1200px，能塞下的日期标签差三倍。用 ResizeObserver
  // 量实际宽度再定抽稀步长——固定「每 3 个月一个」在近3月视图里只剩 1 个标签，
  // 在手机上又会糊成一片。
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1200);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 每个月取第一根做刻度（705 个点全标会糊成一片），再按宽度抽稀。
  const ticks = useMemo(() => {
    const firsts: string[] = [];
    let last = '';
    for (const p of view) {
      const m = p.date.slice(0, 6);
      if (m !== last) {
        firsts.push(p.date);
        last = m;
      }
    }
    // "2024-01" 这类标签约 44px，留点间距按 60px 一个算
    const maxLabels = Math.max(2, Math.min(12, Math.floor(width / 60)));
    const step = Math.max(1, Math.ceil(firsts.length / maxLabels));
    return firsts.filter((_, i) => i % step === 0);
  }, [view, width]);

  const thYi = threshold / 1e8;
  const hasData = view.length > 0;
  const clipped = view.some((p) => Math.abs(p.net) > Y_CAP);
  const today = dirLabel(stats.todayDir);
  const lastAct = dirLabel(stats.lastActiveDir);

  // 上下两张图共用同一个浮层，点累计曲线看到的就是点柱子看到的那一份数据。
  // 累计单列一行，是因为「今天搬了多少」和「这两年攒了多少」是两个量级的数，
  // 混在一行看容易把 30 亿当成 3000 亿。
  const tip = ({ active: on, payload }: { active?: boolean; payload?: any[] }) => {
    if (!on || !payload || !payload.length) return null;
    const p = payload[0].payload as Record<string, any>;
    const hit = Math.abs(p.net) >= thYi;
    const dir: FlowDir | null = !hit ? null : p.net > 0 ? 'buy' : 'sell';
    const d = dirLabel(dir);
    return (
      <div className="rounded-md bg-white/95 px-2 py-1.5 shadow-md ring-1 ring-slate-200 text-[10px] leading-relaxed">
        <div className="flex items-center gap-1.5 mb-0.5">
          <span className="font-medium text-slate-600 tabular-nums">{md(p.date)}</span>
          <span className={`px-1 rounded text-[9px] ${d.cls}`}>{d.text}</span>
        </div>
        <p className={netCls(p.net)}>
          当日净申赎{' '}
          <span className="font-bold tabular-nums">
            {p.net > 0 ? '+' : ''}
            {p.net.toFixed(1)} 亿
          </span>
        </p>
        <p className="text-blue-500">
          累计净申赎{' '}
          <span className="font-bold tabular-nums">
            {p.cum > 0 ? '+' : ''}
            {p.cum.toFixed(0)} 亿
          </span>
        </p>
        {shownIdx.map((c) => {
          const v = p[`x_${c}`];
          const n = p[`i_${c}`];
          if (typeof v !== 'number' || typeof n !== 'number') return null;
          return (
            <p key={c} className="tabular-nums" style={{ color: idxColor(c) }}>
              {idxNames[c]}{' '}
              <span className="font-bold">{v.toFixed(0)}</span>
              <span className="ml-1 text-[9px] opacity-80">
                ({n >= 100 ? '+' : ''}
                {(n - 100).toFixed(1)}%)
              </span>
            </p>
          );
        })}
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
              stats.todayActive ? today.cls : 'bg-slate-100 text-slate-500'
            }`}
          >
            {stats.todayActive ? `国家队${today.text} ${thYi.toFixed(0)} 亿+` : '常态'}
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
            <p className="text-[9px] text-slate-400 mb-0.5">操作阈值（买卖双向）</p>
            <p className="text-base font-bold tabular-nums text-slate-700">±{thYi.toFixed(0)} 亿</p>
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
                ? `已连续 ${stats.streak} 天${stats.streakDir === 'sell' ? '卖出' : '买入'}`
                : stats.lastActive
                  ? `上次 ${md(stats.lastActive)} ${lastAct.text}`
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

        {/* 上：每日净申赎柱（左轴 ±500 亿）；下：累计净申赎线。两个量纲差一个数量级，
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
                  <Tooltip
                    cursor={{ fill: 'rgba(148,163,184,0.12)' }}
                    content={tip}
                    wrapperStyle={{ outline: 'none', zIndex: 20 }}
                  />
                  <ReferenceLine y={thYi} stroke="#dc2626" strokeDasharray="4 3" strokeOpacity={0.65} />
                  <ReferenceLine y={-thYi} stroke="#059669" strokeDasharray="4 3" strokeOpacity={0.65} />
                  <ReferenceLine y={0} stroke="#cbd5e1" />
                  <Bar dataKey="net" isAnimationActive={false}>
                    {view.map((p, i) => (
                      // 超过阈值的柱子画满色、没到的削到一半透明：44% 的交易日都会
                      // 过 ±50 亿这条线，二值化的"在干活/没干活"已经没有区分度，
                      // 靠深浅反而能一眼看出哪几段是真在搬仓。
                      <Cell
                        key={i}
                        fill={p.net >= 0 ? '#ef4444' : '#10b981'}
                        fillOpacity={Math.abs(p.net) >= thYi ? 1 : 0.5}
                      />
                    ))}
                  </Bar>
                </ComposedChart>
              </ResponsiveContainer>
            </div>

            {/* 累计：单独一条带子，只保留零轴、不做刻度。不填充面积——
                cum 全为负时 baseValue=0 会把整块区域填成实心，反而看不出曲线。
                这里也挂同一份 Tooltip：点曲线能看到当天的累计值和当日净申赎。 */}
            <div className="h-[118px] mt-0.5" ref={wrapRef}>
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={view} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
                  <XAxis
                    dataKey="date"
                    ticks={ticks}
                    tickFormatter={ym}
                    tick={{ fontSize: 9, fill: '#94a3b8' }}
                    axisLine={{ stroke: '#e2e8f0' }}
                    tickLine={false}
                    interval="preserveStartEnd"
                  />
                  {/* 没叠指数时这根轴保持隐形（纯看形状）；一旦叠了指数就必须
                      给出刻度——左轴 auto 会把近3月 ±200 亿的波动拉满整个高度，
                      和右轴的 61~108 并排看，会被误读成"资金和指数同幅度波动"。 */}
                  <YAxis
                    yAxisId="cum"
                    tick={shownIdx.length ? { fontSize: 9, fill: '#3b82f6' } : false}
                    tickFormatter={(v: number) =>
                      Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`
                    }
                    tickCount={3}
                    axisLine={false}
                    tickLine={false}
                    width={shownIdx.length ? 44 : 40}
                    domain={['dataMin', 'dataMax']}
                  />
                  {/* 右轴只在有指数时出现：刻度是归一化后的相对值，
                      100 = 区间起点，120 = 涨了 20% */}
                  {shownIdx.length > 0 && (
                    <YAxis
                      yAxisId="idx"
                      orientation="right"
                      domain={idxDomain}
                      ticks={idxTicks}
                      tick={{ fontSize: 8, fill: '#94a3b8' }}
                      tickFormatter={(v: number) => `${v}`}
                      axisLine={false}
                      tickLine={false}
                      width={26}
                      allowDecimals={false}
                    />
                  )}
                  <Tooltip
                    cursor={{ stroke: '#94a3b8', strokeDasharray: '3 3' }}
                    content={tip}
                    wrapperStyle={{ outline: 'none', zIndex: 20 }}
                  />
                  <ReferenceLine yAxisId="cum" y={0} stroke="#cbd5e1" strokeDasharray="3 3" />
                  <Line
                    yAxisId="cum"
                    type="monotone"
                    dataKey="cum"
                    stroke="#3b82f6"
                    strokeWidth={1.5}
                    dot={false}
                    activeDot={{ r: 3, fill: '#3b82f6' }}
                    isAnimationActive={false}
                  />
                  {shownIdx.map((c) => (
                    <Line
                      key={c}
                      yAxisId="idx"
                      type="monotone"
                      dataKey={`i_${c}`}
                      stroke={idxColor(c)}
                      strokeWidth={1.4}
                      strokeOpacity={0.9}
                      dot={false}
                      connectNulls
                      activeDot={{ r: 3, fill: idxColor(c) }}
                      isAnimationActive={false}
                    />
                  ))}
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
          {idxCodes.length > 0 && (
            // 整组包起来，窄屏时一起换行，不至于把"创业板指"和"万得全A"拆到两行
            <span className="flex items-center gap-1">
              <span className="text-slate-400">叠加</span>
              {idxCodes.map((c) => (
                <button
                  key={c}
                  onClick={() => setIdxShow((m) => ({ ...m, [c]: !m[c] }))}
                  className={`flex items-center gap-1 px-1.5 py-px rounded ring-1 transition-colors ${
                    idxShow[c]
                      ? 'bg-slate-50 ring-slate-200 text-slate-600'
                      : 'ring-slate-100 text-slate-400 hover:ring-slate-200 hover:text-slate-500'
                  }`}
                  title={idxShow[c] ? `隐藏${idxNames[c]}` : `叠加${idxNames[c]}`}
                >
                  <span
                    className="inline-block w-3 h-[2px] rounded"
                    style={{ background: idxShow[c] ? idxColor(c) : '#dbe3ec' }}
                  />
                  {idxNames[c]}
                </button>
              ))}
            </span>
          )}
          <span className="flex items-center gap-1">
            <span className="inline-block w-3 border-t border-dashed border-red-500" />
            ±{thYi.toFixed(0)} 亿阈值
          </span>
          <span className="hidden sm:inline">柱子深色 = 该日越过阈值</span>
          {clipped && <span className="text-slate-400">纵轴截断 ±{Y_CAP} 亿，极端日看提示</span>}
          <span className="ml-auto tabular-nums">
            {/* 用 asOf 而不是 coverage.last：后者可能停在只有沪市的那一天，
                和曲线末端对不上（显示"截至 12-04"但线只到 12-03） */}
            份额当日盘后披露（深市偏晚）· 截至 {md(asOf)} · {series.length} 个交易日
          </span>
          {pending && (
            <span className="px-1 rounded bg-amber-100 text-amber-700 tabular-nums">
              {md(pending)} 待深市披露
            </span>
          )}
        </div>
        <p className="mt-1 text-[9px] leading-relaxed text-slate-400">
          买卖双向：单日净申购 ≥ {thYi.toFixed(0)} 亿记一次买入（{stats.buyDays} 天），净赎回 ≥{' '}
          {thYi.toFixed(0)} 亿记一次卖出（{stats.sellDays} 天），合计 {stats.activeDays}/
          {stats.days} 个交易日（
          {stats.activeRate != null ? `${(stats.activeRate * 100).toFixed(0)}%` : '—'}）。
          曲线只统计一级市场申赎，不含二级市场直接买入；2024-10 起纳入 4 只中证A500ETF，
          之前是 14 只，跨期比较时留意口径变化。
          {idxCodes.length > 0 &&
            ' 叠加指数按区间起点 = 100 归一化（右侧刻度），点下方图例可开关；万得全A 用中证全指（000985）代理，点位与万得口径略有差异。'}
        </p>
      </CardContent>
    </Card>
  );
}
