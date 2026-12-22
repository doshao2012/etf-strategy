'use client';

import { useMemo, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import {
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
} from 'recharts';
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Activity,
  Radar,
  Info,
  Zap,
  Shield,
} from 'lucide-react';
import type {
  AiRotationResponse,
  AiRotationVersion,
  AiRotationHolding,
  AiRotationRangeStats,
} from '@/lib/api';

export type AiRotationVersionKey = AiRotationVersion['key'];

type Data = AiRotationResponse['data'];
type RangeKey = '1y' | '3y' | '2020' | 'all';
type DetailTab = 'yearly' | 'trades' | 'params';
type PoolKey = 'chinext' | 'kc50' | 'kc100' | 'wildcard';

const RANGE_OPTIONS: { key: RangeKey; label: string }[] = [
  { key: '1y', label: '近1年' },
  { key: '3y', label: '近3年' },
  { key: '2020', label: '2020至今' },
  { key: 'all', label: '2017至今' },
];

const RANGE_LABELS: Record<RangeKey, string> = {
  '1y': '近1年',
  '3y': '近3年',
  '2020': '2020至今',
  all: '2017至今',
};

const VERSION_THEME: Record<
  AiRotationVersionKey,
  {
    color: string;
    bar: string;
    softBg: string;
    border: string;
    badgeBg: string;
    text: string;
  }
> = {
  conservative: {
    color: '#2563eb',
    bar: 'bg-blue-600',
    softBg: 'bg-blue-50/70',
    border: 'border-blue-200',
    badgeBg: 'bg-blue-600 text-white',
    text: 'text-blue-700',
  },
  balanced: {
    color: '#7c3aed',
    bar: 'bg-violet-600',
    softBg: 'bg-violet-50/70',
    border: 'border-violet-200',
    badgeBg: 'bg-violet-600 text-white',
    text: 'text-violet-700',
  },
  aggressive: {
    color: '#dc2626',
    bar: 'bg-red-600',
    softBg: 'bg-red-50/70',
    border: 'border-red-200',
    badgeBg: 'bg-red-600 text-white',
    text: 'text-red-600',
  },
};

const ACTION_STYLE: Record<
  AiRotationVersion['action']['type'],
  { pill: string; box: string }
> = {
  hold: {
    pill: 'bg-slate-100 text-slate-700 border border-slate-200',
    box: 'bg-slate-50/80 border border-slate-200/80',
  },
  rebalance: {
    pill: 'bg-amber-500 text-white',
    box: 'bg-amber-50/70 border border-amber-200',
  },
  defend: {
    pill: 'bg-emerald-600 text-white',
    box: 'bg-emerald-50/70 border border-emerald-200',
  },
};

const POOL_TABS: { key: PoolKey; label: string }[] = [
  { key: 'chinext', label: '创业板子池' },
  { key: 'kc50', label: '科创50子池' },
  { key: 'kc100', label: '科创100子池' },
];

function signedPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '-';
  return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}%`;
}

function pctColor(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return 'text-slate-400';
  if (v > 0) return 'text-red-500';
  if (v < 0) return 'text-emerald-600';
  return 'text-slate-500';
}

function statusBadgeClass(status: string): string {
  if (status === '正常' || status === '合格') {
    return 'bg-emerald-50 text-emerald-700 border border-emerald-200';
  }
  if (status.includes('暴跌') || status.includes('过热')) {
    return 'bg-red-50 text-red-600 border border-red-200';
  }
  return 'bg-slate-100 text-slate-500 border border-slate-200';
}

function HoldingRow({
  h,
  showHoldDays,
}: {
  h: AiRotationHolding;
  showHoldDays?: boolean;
}) {
  const showProxyTag =
    Boolean(h.sourceBoardName) && h.sourceBoard && h.sourceBoard !== h.code;
  return (
    <div className="flex items-center justify-between gap-2 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-sm font-semibold text-slate-800 truncate">
            {h.name}
          </span>
          <span className="text-[11px] font-mono text-slate-400">{h.code}</span>
          {h.isDefensive && (
            <span className="px-1.5 py-0.2 text-[10px] rounded bg-emerald-100 text-emerald-700 font-medium">
              防御
            </span>
          )}
          {showProxyTag && (
            <span className="px-1.5 py-0.2 text-[10px] rounded bg-indigo-50 text-indigo-600 font-medium">
              {h.sourceBoardName}映射
              {h.proxyRet40 !== null && h.proxyRet40 !== undefined
                ? ` · 40日${signedPct(h.proxyRet40, 1)}`
                : ''}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2.5 flex-wrap mt-0.5 text-[11px] text-slate-500">
          {h.price !== undefined && h.price !== null && (
            <span className="font-mono text-slate-600">
              {h.price.toFixed(3)}
            </span>
          )}
          {h.changePct !== undefined && h.changePct !== null && (
            <span className={`font-medium ${pctColor(h.changePct)}`}>
              今日 {signedPct(h.changePct, 2)}
            </span>
          )}
          {showHoldDays && h.holdDays !== undefined && (
            <span className="text-slate-400">
              已持 {h.holdDays} 交易日
              {h.entryDate ? ` (${h.entryDate.slice(5)})` : ''}
            </span>
          )}
        </div>
      </div>
      <span className="text-base font-bold text-slate-800 font-mono shrink-0">
        {h.weight.toFixed(0)}%
      </span>
    </div>
  );
}

interface ChartPoint {
  day: string;
  conservativeRet: number;
  balancedRet: number;
  aggressiveRet: number;
  hs300Ret?: number;
  conservativeNav: number;
  balancedNav: number;
  aggressiveNav: number;
  hs300Nav?: number;
}

function CustomCurveTooltip({
  active,
  payload,
  label,
  selectedKey,
  compareAll,
}: {
  active?: boolean;
  payload?: Array<{ payload: ChartPoint }>;
  label?: string;
  selectedKey: AiRotationVersionKey;
  compareAll: boolean;
}) {
  if (!active || !payload || !payload.length) return null;
  const pt = payload[0].payload;
  const allVersions: Array<{
    key: AiRotationVersionKey;
    name: string;
    color: string;
    ret: number;
    nav: number;
  }> = [
    {
      key: 'conservative',
      name: '稳健版（宽基）',
      color: VERSION_THEME.conservative.color,
      ret: pt.conservativeRet,
      nav: pt.conservativeNav,
    },
    {
      key: 'balanced',
      name: '均衡版（行业控波）',
      color: VERSION_THEME.balanced.color,
      ret: pt.balancedRet,
      nav: pt.balancedNav,
    },
    {
      key: 'aggressive',
      name: '激进版（满血行业）',
      color: VERSION_THEME.aggressive.color,
      ret: pt.aggressiveRet,
      nav: pt.aggressiveNav,
    },
  ];

  const shown = compareAll
    ? allVersions
    : allVersions.filter((v) => v.key === selectedKey);

  return (
    <div className="bg-white/95 backdrop-blur border border-slate-200 shadow-lg rounded-lg px-3 py-2 text-xs">
      <p className="font-semibold text-slate-700 mb-1.5 border-b border-slate-100 pb-1">
        {label}
      </p>
      <div className="space-y-1">
        {shown.map((it) => (
          <div key={it.key} className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-slate-600">
              <span
                className="w-2.5 h-2.5 rounded-sm inline-block shrink-0"
                style={{ backgroundColor: it.color }}
              />
              {it.name}
            </span>
            <span className={`font-mono font-semibold ${pctColor(it.ret)}`}>
              {signedPct(it.ret, 1)}
              <span className="text-[10px] text-slate-400 font-normal ml-1">
                ({it.nav.toFixed(2)}x)
              </span>
            </span>
          </div>
        ))}
        {pt.hs300Ret !== undefined && (
          <div className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-slate-500">
              <span className="w-2.5 h-2.5 rounded-sm inline-block shrink-0 bg-slate-400" />
              沪深300基准
            </span>
            <span className={`font-mono font-semibold ${pctColor(pt.hs300Ret)}`}>
              {signedPct(pt.hs300Ret, 1)}
              <span className="text-[10px] text-slate-400 font-normal ml-1">
                ({pt.hs300Nav?.toFixed(2)}x)
              </span>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

export default function AiRotationCard({
  data,
  selectedKey,
  onSelectKey,
  lastUpdate,
}: {
  data: Data;
  selectedKey: AiRotationVersionKey;
  onSelectKey: (key: AiRotationVersionKey) => void;
  lastUpdate?: string;
}) {
  const { meta, regime, wildcard, versions, equityCurve, broadBoard, dynamicPools } = data;
  const activeLb = regime?.activeLookback ?? broadBoard[0]?.lookbackDays ?? 25;
  const isDeepBear = Boolean(regime?.isDeepBear);

  const [range, setRange] = useState<RangeKey>('all');
  const [compareAll, setCompareAll] = useState(false);
  const [detailTab, setDetailTab] = useState<DetailTab>('yearly');
  const [showAllTrades, setShowAllTrades] = useState(false);
  const [activePool, setActivePool] = useState<PoolKey>('chinext');
  const [showAllPool, setShowAllPool] = useState(false);
  const [showWildcardDetail, setShowWildcardDetail] = useState(false);

  const version =
    versions.find((v) => v.key === selectedKey) || versions[0];
  const theme = VERSION_THEME[version.key];
  const actStyle = ACTION_STYLE[version.action.type];
  const isAggressive = version.key === 'aggressive';
  const usesProxy = version.params.enableBoardProxy;
  const stats: AiRotationRangeStats | null =
    version.backtest.ranges[range] || version.backtest.ranges.all || null;

  // 按区间切分并归一化净值与收益率
  const chartData = useMemo<ChartPoint[]>(() => {
    if (!equityCurve.length) return [];
    let filtered = equityCurve;
    if (range === '2020') {
      const sub = equityCurve.filter((p) => p.day >= '2020-01-02');
      if (sub.length >= 2) filtered = sub;
    } else if (range !== 'all') {
      const years = range === '1y' ? 1 : 3;
      const lastTs = new Date(equityCurve[equityCurve.length - 1].day).getTime();
      const cutoff = lastTs - years * 365 * 24 * 3600 * 1000;
      const sub = equityCurve.filter((p) => new Date(p.day).getTime() >= cutoff);
      if (sub.length >= 2) filtered = sub;
    }
    const base = filtered[0];
    const bCon = base.conservative || 1;
    const bBal = base.balanced || 1;
    const bAgg = base.aggressive || 1;
    const b300 = base.hs300 || 0;

    return filtered.map((p) => {
      const cNav = p.conservative / bCon;
      const baNav = p.balanced / bBal;
      const aNav = p.aggressive / bAgg;
      const hNav = b300 > 0 && p.hs300 ? p.hs300 / b300 : undefined;
      return {
        day: p.day,
        conservativeNav: Number(cNav.toFixed(4)),
        balancedNav: Number(baNav.toFixed(4)),
        aggressiveNav: Number(aNav.toFixed(4)),
        hs300Nav: hNav !== undefined ? Number(hNav.toFixed(4)) : undefined,
        conservativeRet: Number(((cNav - 1) * 100).toFixed(2)),
        balancedRet: Number(((baNav - 1) * 100).toFixed(2)),
        aggressiveRet: Number(((aNav - 1) * 100).toFixed(2)),
        hs300Ret:
          hNav !== undefined ? Number(((hNav - 1) * 100).toFixed(2)) : undefined,
      };
    });
  }, [equityCurve, range]);

  const xTicks = useMemo(() => {
    if (!chartData.length) return [];
    const seen = new Set<string>();
    const ticks: string[] = [];
    for (const p of chartData) {
      const key =
        range === '1y'
          ? `${p.day.slice(0, 4)}-Q${Math.floor((Number(p.day.slice(5, 7)) - 1) / 3) + 1}`
          : p.day.slice(0, 4);
      if (!seen.has(key)) {
        seen.add(key);
        ticks.push(p.day);
      }
    }
    return ticks;
  }, [chartData, range]);

  // 紧贴可见曲线的线性 Y 轴范围（只看当前版本时自适应当前版本幅度，曲线更饱满！）
  const yReturnDomain = useMemo<[number, number] | ['auto', 'auto']>(() => {
    if (!chartData.length) return ['auto', 'auto'];
    const activeRetKey = `${version.key}Ret` as
      | 'conservativeRet'
      | 'balancedRet'
      | 'aggressiveRet';
    let lo = 0;
    let hi = 0;
    for (const p of chartData) {
      const vals = compareAll
        ? [p.conservativeRet, p.balancedRet, p.aggressiveRet, p.hs300Ret]
        : [p[activeRetKey], p.hs300Ret];
      for (const v of vals) {
        if (v !== undefined && !Number.isNaN(v)) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
    }
    const span = Math.max(hi - lo, 10);
    return [
      Math.floor(lo - Math.max(span * 0.05, 5)),
      Math.ceil(hi + Math.max(span * 0.07, 5)),
    ];
  }, [chartData, version.key, compareAll]);

  // 第一层 6 宽基：按当前版本口径实时计算状态、得分、目标仓位并排序
  const boardRows = useMemo(() => {
    return broadBoard
      .map((r) => {
        const displayStatus =
          r.status === '仅激进合格'
            ? isAggressive
              ? '正常'
              : '杂波过滤'
            : r.status;
        const score = isAggressive ? r.scoreAgg : r.scoreStd;
        const alloc =
          score === null ? 0 : isAggressive ? 100 : r.allocStd;
        return { ...r, displayStatus, activeScore: score, activeAlloc: alloc };
      })
      .sort(
        (a, b) =>
          Number(a.activeScore === null) - Number(b.activeScore === null) ||
          (b.activeScore ?? -999) - (a.activeScore ?? -999)
      );
  }, [broadBoard, isAggressive]);

  const yearlyList = useMemo(
    () => [...(version.backtest.yearly || [])].sort((a, b) => b.year - a.year),
    [version.backtest.yearly]
  );
  const trades = version.backtest.recentTrades || [];
  const visibleTrades = showAllTrades ? trades : trades.slice(0, 6);
  const poolTabs = useMemo(() => {
    const base: { key: PoolKey; label: string }[] = [...POOL_TABS];
    if (dynamicPools?.wildcard) {
      base.push({
        key: 'wildcard',
        label: `${dynamicPools.wildcard.name.replace('ETF', '')}外卡子池`,
      });
    }
    return base;
  }, [dynamicPools?.wildcard]);

  const effectivePoolKey: PoolKey =
    activePool === 'wildcard' && !dynamicPools?.wildcard ? 'chinext' : activePool;
  const poolItems =
    effectivePoolKey === 'wildcard'
      ? dynamicPools?.wildcard?.items || []
      : dynamicPools?.[effectivePoolKey] || [];
  const visiblePoolItems = showAllPool ? poolItems : poolItems.slice(0, 6);
  const isSettledClose = meta.prevConfirmedDate === meta.quoteDate;

  return (
    <div className="space-y-3">
      {/* ==================== 1. 版本切换 · 当前持仓与今日预计推荐（合并总览卡） ==================== */}
      <Card className="py-0 gap-0 bg-white border border-slate-200 shadow-sm overflow-hidden">
        <div className={`h-1 w-full ${theme.bar}`} />
        <CardContent className="p-3 sm:p-4 space-y-2.5">
          {/* 顶行：状态摘要 + 更新时间 + 操作标签 */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap min-w-0">
              <Shield className="w-4 h-4 text-indigo-600 shrink-0" />
              <span className="font-bold text-slate-800 text-sm sm:text-base">
                {version.name}
              </span>
              <span
                className={`px-1.5 py-0.5 text-[10px] sm:text-[11px] font-medium rounded ${theme.badgeBg}`}
              >
                {version.badge}
              </span>
              {regime && (
                <span
                  className={`px-1.5 py-0.5 text-[10px] sm:text-[11px] font-semibold rounded ${
                    regime.state === 'bear'
                      ? 'bg-emerald-600 text-white'
                      : regime.state === 'bull'
                      ? 'bg-red-500 text-white'
                      : 'bg-amber-100 text-amber-800 border border-amber-200'
                  }`}
                  title={regime.reason}
                >
                  {regime.state === 'bear'
                    ? `全面深熊 · ${activeLb}日`
                    : regime.state === 'bull'
                    ? `明确牛市 · ${activeLb}日`
                    : `震荡市 · ${activeLb}日`}
                </span>
              )}
              <span className="text-[11px] text-slate-400 hidden sm:inline">
                {meta.marketStatus}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] sm:text-[11px] text-slate-400">
                {meta.quoteDate.slice(5)}
                {meta.quoteTime ? ` ${meta.quoteTime.slice(0, 5)}` : lastUpdate ? ` · ${lastUpdate}` : ''}
              </span>
              <span
                className={`px-2 py-0.5 text-[11px] font-semibold rounded ${actStyle.pill}`}
              >
                {version.action.label}
              </span>
            </div>
          </div>

          {/* 三版本一键切换器 */}
          <div className="grid grid-cols-3 gap-1.5 bg-slate-100 p-1 rounded-lg">
            {versions.map((v) => {
              const isAct = v.key === version.key;
              const vTheme = VERSION_THEME[v.key];
              return (
                <button
                  key={v.key}
                  type="button"
                  onClick={() => onSelectKey(v.key)}
                  className={`relative rounded-md py-1.5 px-1.5 sm:px-2.5 text-center transition-all cursor-pointer ${
                    isAct
                      ? `${vTheme.badgeBg} shadow-xs`
                      : 'bg-transparent text-slate-600 hover:bg-white/70'
                  }`}
                >
                  <div className="flex items-center justify-center gap-1">
                    <span className="text-xs sm:text-sm font-bold leading-tight">
                      {v.name}
                    </span>
                    {v.action.changed && (
                      <span
                        className={`px-1 py-0.2 text-[9px] rounded font-semibold leading-tight ${
                          isAct
                            ? 'bg-white/20 text-white'
                            : v.action.type === 'defend'
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-amber-100 text-amber-700'
                        }`}
                      >
                        {v.action.type === 'defend' ? '防御' : '调仓'}
                      </span>
                    )}
                  </div>
                  <p
                    className={`text-[10px] mt-0.5 leading-tight truncate ${
                      isAct ? 'text-white/85' : 'text-slate-400'
                    }`}
                  >
                    {v.badge}
                  </p>
                </button>
              );
            })}
          </div>

          {/* 当前持仓 vs 今日预计推荐（紧凑双栏） */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 items-stretch">
            {/* 左：确认持仓 */}
            <div className="bg-slate-50 border border-slate-200/70 rounded-lg p-2.5 sm:p-3 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                  <span className="font-semibold text-slate-600">
                    {isSettledClose ? '当前持仓（收盘确认）' : '当前持仓（昨日确认）'}
                  </span>
                  <span>{meta.prevConfirmedDate.slice(5)}</span>
                </div>
                {version.currentHoldings.length > 0 ? (
                  <div className="divide-y divide-slate-200/60">
                    {version.currentHoldings.map((h) => (
                      <HoldingRow
                        key={`cur-${version.key}-${h.code}`}
                        h={h}
                        showHoldDays
                      />
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-400 py-1.5">空仓</p>
                )}
              </div>
            </div>

            {/* 右：今日实时预计推荐 / 收盘确认状态 */}
            <div className={`rounded-lg p-2.5 sm:p-3 flex flex-col justify-between ${actStyle.box}`}>
              <div>
                <div className="flex items-center justify-between text-[11px] mb-1">
                  <span className="font-semibold text-slate-700 flex items-center gap-1">
                    <ArrowRight className="w-3.5 h-3.5 text-slate-500" />
                    {isSettledClose ? '最新收盘持仓' : '今日预计推荐'}
                  </span>
                  <span className="text-slate-500">
                    {isSettledClose ? '盘中 14:20 执行' : '14:20 执行参考'}
                  </span>
                </div>
                {version.recommendedHoldings.length > 0 ? (
                  <div className="divide-y divide-slate-200/60">
                    {version.recommendedHoldings.map((h) => (
                      <HoldingRow
                        key={`rec-${version.key}-${h.code}`}
                        h={h}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-400 py-1.5">空仓</p>
                )}
              </div>

              {/* 调仓指令 */}
              {version.action.changed && version.action.orders.length > 0 ? (
                <div className="mt-1.5 pt-1.5 border-t border-slate-200/70 space-y-1">
                  {version.action.orders.map((o) => {
                    const isSell = o.side === '清仓' || o.side === '减仓';
                    return (
                      <div
                        key={`${o.side}-${o.code}`}
                        className="flex items-center justify-between text-xs"
                      >
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`px-1.5 py-0.2 text-[10px] rounded font-semibold shrink-0 ${
                              isSell
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-red-100 text-red-600'
                            }`}
                          >
                            {o.side}
                          </span>
                          <span className="text-slate-700 font-medium truncate">
                            {o.name}
                          </span>
                        </span>
                        <span className="font-mono text-[11px] text-slate-600 shrink-0 ml-2">
                          {o.fromWeight.toFixed(0)}%→{o.toWeight.toFixed(0)}%
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="mt-1.5 pt-1.5 border-t border-slate-200/60 text-[11px] text-slate-500">
                  {isSettledClose
                    ? version.action.summary
                    : '与昨日持仓一致（未超 10% 漂移死区），继续持有'}
                </p>
              )}
            </div>
          </div>

          {/* 当前版本核心规则胶囊 + 一句话说明 */}
          <div className="pt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-medium">
              {version.params.enableBoardProxy ? '全市场行业40日选强' : '核心宽基直投'}
            </span>
            <span
              className={`px-1.5 py-0.5 rounded font-medium ${
                isDeepBear
                  ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                  : 'bg-slate-100 text-slate-700'
              }`}
              title={regime?.reason}
            >
              {isDeepBear ? `深熊·全员${activeLb}日` : `主周期${activeLb}日`}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-slate-100 font-mono text-slate-700">
              {usesProxy ? '宽基' : ''}R²≥{version.params.r2Floor.toFixed(2)}
            </span>
            {usesProxy && version.params.proxyR2Floor ? (
              <span className="px-1.5 py-0.5 rounded bg-slate-100 font-mono text-slate-700">
                行业R²≥{version.params.proxyR2Floor.toFixed(2)}
              </span>
            ) : null}
            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
              {version.params.volTarget ? `控波${(version.params.volTarget * 100).toFixed(0)}%` : '不控波满仓'}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
              {version.params.enableDualGrowthSplit ? '双创各半仓' : '集中Top1'}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-medium">
              14:20执行
            </span>
            <span className="text-slate-400 hidden sm:inline ml-1">
              {version.tagline}
            </span>
          </div>
        </CardContent>
      </Card>

      {/* ==================== 2. 实时底层打分雷达（跟随当前版本联动） ==================== */}
      <Card className="py-0 gap-0 bg-white border border-slate-200 shadow-sm">
        <CardContent className="p-3 sm:p-4 space-y-4">
          {/* 第0层：三态牛熊周期 + 牛市非双创宽基外卡 */}
          {(wildcard || regime) && (
            <div
              className={`rounded-lg border p-2.5 sm:p-3 ${
                wildcard?.activeCode
                  ? 'bg-amber-50/70 border-amber-200'
                  : isDeepBear
                  ? 'bg-emerald-50/70 border-emerald-200'
                  : 'bg-slate-50/80 border-slate-200/80'
              }`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <Zap
                    className={`w-3.5 h-3.5 shrink-0 ${
                      wildcard?.activeCode
                        ? 'text-amber-600'
                        : isDeepBear
                        ? 'text-emerald-600'
                        : 'text-slate-400'
                    }`}
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    第0层 · 三态牛熊与外卡
                  </span>
                  {regime && (
                    <span
                      className={`px-1.5 py-0.2 text-[10px] rounded font-semibold ${
                        regime.state === 'bear'
                          ? 'bg-emerald-600 text-white'
                          : regime.state === 'bull'
                          ? 'bg-red-500 text-white'
                          : 'bg-amber-100 text-amber-800 border border-amber-200'
                      }`}
                      title={regime.reason}
                    >
                      {regime.label} · {regime.state === 'bear' ? `全员切${activeLb}日` : `${activeLb}日`}
                    </span>
                  )}
                  {wildcard &&
                    (wildcard.activeCode ? (
                      <span className="px-1.5 py-0.2 text-[10px] rounded bg-amber-500 text-white font-semibold">
                        外卡激活 · {wildcard.activeName}
                      </span>
                    ) : (
                      <span className="px-1.5 py-0.2 text-[10px] rounded bg-slate-200/80 text-slate-600 font-medium">
                        外卡待机
                      </span>
                    ))}
                </div>
                {wildcard && (
                  <div className="flex items-center gap-2 text-[11px] text-slate-400">
                    <span className="hidden sm:inline">
                      {wildcard.preset} · {wildcard.mode} · {wildcard.freq}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowWildcardDetail((v) => !v)}
                      className="inline-flex items-center gap-0.5 text-indigo-600 hover:text-indigo-700 font-medium"
                    >
                      {showWildcardDetail ? '收起' : '5宽基对照'}
                      {showWildcardDetail ? (
                        <ChevronUp className="w-3 h-3" />
                      ) : (
                        <ChevronDown className="w-3 h-3" />
                      )}
                    </button>
                  </div>
                )}
              </div>

              <div className="mt-1.5 flex items-center gap-x-3 gap-y-1 flex-wrap text-[11px] text-slate-600">
                {regime && (
                  <>
                    <span className="inline-flex items-center gap-1">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          regime.isBull
                            ? 'bg-red-500'
                            : regime.hs300BelowBoth
                            ? 'bg-emerald-600'
                            : 'bg-amber-400'
                        }`}
                      />
                      沪深300
                      {regime.hs300Price !== null && (
                        <span className="font-mono text-slate-500">
                          {regime.hs300Price.toFixed(3)}
                        </span>
                      )}
                      {regime.isBull
                        ? '(站上MA60/120)'
                        : regime.hs300BelowBoth
                        ? '(破MA60&120)'
                        : '(均线震荡)'}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          regime.cyBelowBoth ? 'bg-emerald-600' : 'bg-slate-400'
                        }`}
                      />
                      创业板
                      {regime.cyPrice !== null && (
                        <span className="font-mono text-slate-500">
                          {regime.cyPrice.toFixed(3)}
                        </span>
                      )}
                      {regime.cyBelowBoth ? '(破MA60&120)' : '(未双破)'}
                    </span>
                  </>
                )}
                {wildcard?.liveCheck.leaderName && wildcard?.liveCheck.bestGrowthName && (
                  <span className="font-mono text-[11px]">
                    外卡 {wildcard.liveCheck.leaderName.replace('ETF', '')}{' '}
                    <b className={pctColor(wildcard.liveCheck.leaderRet60)}>
                      {signedPct(wildcard.liveCheck.leaderRet60, 1)}
                    </b>
                    {' vs '}
                    {wildcard.liveCheck.bestGrowthName.replace('ETF', '')}{' '}
                    <b className={pctColor(wildcard.liveCheck.bestGrowthRet60)}>
                      {signedPct(wildcard.liveCheck.bestGrowthRet60, 1)}
                    </b>
                    {wildcard.liveCheck.leadMargin !== null && (
                      <span className="text-slate-400 ml-1">
                        (差 {signedPct(wildcard.liveCheck.leadMargin, 1)})
                      </span>
                    )}
                  </span>
                )}
              </div>

              {wildcard && showWildcardDetail && (
                <div className="mt-2 pt-2 border-t border-slate-200/70 space-y-2">
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    触发条件：月初首个交易日判定（最近判定日 {wildcard.evalDate}），沪深300 &gt; MA60 且 &gt; MA120，且 5 大非双创宽基中最强者近 {wildcard.lookback} 日涨幅 ≥ +{wildcard.minRetPct}% 并领先最强双创 ≥ +{wildcard.marginPct}% 时，临时加入第一层与双创同场竞争；另当沪深300与创业板同时跌破 MA60 &amp; MA120 时，第一层全员统一切 20 日灵敏周期。
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
                    {wildcard.liveCheck.candidates.map((c) => {
                      const isAct = wildcard.activeCode === c.code;
                      return (
                        <div
                          key={c.code}
                          className={`rounded px-2 py-1.5 border text-[11px] ${
                            isAct
                              ? 'bg-amber-100/70 border-amber-300'
                              : 'bg-white border-slate-200/80'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-semibold text-slate-700 truncate">
                              {c.name.replace('ETF', '')}
                            </span>
                            <span className="text-[10px] font-mono text-slate-400">
                              {c.code}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center justify-between font-mono">
                            <span className={`font-semibold ${pctColor(c.ret60)}`}>
                              {signedPct(c.ret60, 1)}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              差{signedPct(c.vsGrowth, 1)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 第一层：核心宽基（默认6只，外卡激活时7只） */}
          <div>
            <div className="flex items-center justify-between flex-wrap gap-1.5 mb-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <Radar className="w-4 h-4 text-indigo-600" />
                <h3 className="font-semibold text-slate-800 text-sm">
                  {usesProxy ? '第一层 · ' : ''}{boardRows.length}只核心宽基打分
                </h3>
                {regime && (
                  <span
                    className={`px-1.5 py-0.5 text-[10px] rounded font-semibold ${
                      regime.state === 'bear'
                        ? 'bg-emerald-600 text-white'
                        : regime.state === 'bull'
                        ? 'bg-red-500 text-white'
                        : 'bg-amber-100 text-amber-800 border border-amber-200'
                    }`}
                    title={regime.reason}
                  >
                    {regime.label} · {regime.state === 'bear' ? `全员切${activeLb}日` : `${activeLb}日`}
                  </span>
                )}
              </div>
              <span className="text-[11px] text-slate-400">
                R² ≥ {version.params.r2Floor.toFixed(2)} ·{' '}
                {version.params.volTarget
                  ? `控波 ${(version.params.volTarget * 100).toFixed(0)}%`
                  : '满仓不控波'}
              </span>
            </div>

            {/* 移动端紧凑双行列表（零横向滚动） */}
            <div className="sm:hidden divide-y divide-slate-100">
              {boardRows.map((r, idx) => {
                const isTop = idx === 0 && r.activeScore !== null;
                return (
                  <div
                    key={`m-${r.code}`}
                    className={`py-2 px-1.5 rounded ${isTop ? theme.softBg : ''}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-xs font-semibold text-slate-800 truncate">
                          {r.name}
                        </span>
                        <span className="text-[10px] font-mono text-slate-400">
                          {r.code}
                        </span>
                        {r.isWildcard && (
                          <span className="px-1 text-[9px] rounded bg-amber-500 text-white font-semibold shrink-0">
                            外卡
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {r.activeScore !== null && (
                          <span className={`text-xs font-bold font-mono ${theme.text}`}>
                            {r.activeScore.toFixed(2)}分
                            <span className="text-[10px] text-slate-400 font-normal ml-1">
                              ({r.activeAlloc.toFixed(0)}%)
                            </span>
                          </span>
                        )}
                        <span
                          className={`px-1.5 py-0.2 text-[10px] rounded font-medium ${statusBadgeClass(r.displayStatus)}`}
                        >
                          {r.displayStatus}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 mt-1">
                      <span>
                        {r.price.toFixed(3)}{' '}
                        <span className={pctColor(r.changePct)}>
                          {signedPct(r.changePct, 2)}
                        </span>
                      </span>
                      <span className="flex items-center gap-2">
                        <span>
                          {activeLb}d{' '}
                          <b className={`font-medium ${pctColor(r.ann25)}`}>
                            {signedPct(r.ann25, 0)}
                          </b>
                        </span>
                        <span>
                          15d{' '}
                          <b className={`font-medium ${pctColor(r.ann15)}`}>
                            {signedPct(r.ann15, 0)}
                          </b>
                        </span>
                        <span>
                          R² {r.r2 !== null ? r.r2.toFixed(2) : '-'}
                        </span>
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 桌面端表格 */}
            <div className="hidden sm:block overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-1.5 px-2 text-left font-medium">标的</th>
                    <th className="py-1.5 px-2 text-right font-medium">现价 / 今日</th>
                    <th className="py-1.5 px-2 text-right font-medium">{activeLb}日年化</th>
                    <th className="py-1.5 px-2 text-right font-medium">15日年化</th>
                    <th className="py-1.5 px-2 text-right font-medium">R²</th>
                    <th className="py-1.5 px-2 text-right font-medium">有效波动</th>
                    <th className="py-1.5 px-2 text-right font-medium">本版得分</th>
                    <th className="py-1.5 px-2 text-right font-medium">目标仓位</th>
                    <th className="py-1.5 px-2 text-center font-medium">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  {boardRows.map((r, idx) => {
                    const isTop = idx === 0 && r.activeScore !== null;
                    return (
                      <tr
                        key={r.code}
                        className={
                          isTop
                            ? `${theme.softBg}`
                            : 'hover:bg-slate-50/70'
                        }
                      >
                        <td className="py-1.5 px-2 font-sans whitespace-nowrap">
                          <span className="font-semibold text-slate-800">
                            {r.name}
                          </span>
                          <span className="text-[11px] text-slate-400 font-mono ml-1.5">
                            {r.code}
                          </span>
                          {r.isWildcard && (
                            <span className="ml-1.5 px-1.5 py-0.2 text-[10px] rounded bg-amber-500 text-white font-medium">
                              外卡
                            </span>
                          )}
                        </td>
                        <td className="py-1.5 px-2 text-right whitespace-nowrap">
                          <span className="text-slate-700">
                            {r.price.toFixed(3)}
                          </span>
                          <span
                            className={`ml-1.5 text-[11px] ${pctColor(r.changePct)}`}
                          >
                            {signedPct(r.changePct, 2)}
                          </span>
                        </td>
                        <td className={`py-1.5 px-2 text-right ${pctColor(r.ann25)}`}>
                          {signedPct(r.ann25, 1)}
                        </td>
                        <td className={`py-1.5 px-2 text-right ${pctColor(r.ann15)}`}>
                          {signedPct(r.ann15, 1)}
                        </td>
                        <td className="py-1.5 px-2 text-right text-slate-600">
                          {r.r2 !== null ? r.r2.toFixed(3) : '-'}
                        </td>
                        <td className="py-1.5 px-2 text-right text-slate-600">
                          {r.effVol !== null ? `${r.effVol.toFixed(1)}%` : '-'}
                        </td>
                        <td className={`py-1.5 px-2 text-right font-bold ${theme.text}`}>
                          {r.activeScore !== null ? r.activeScore.toFixed(3) : '-'}
                        </td>
                        <td className="py-1.5 px-2 text-right text-slate-600">
                          {r.activeScore !== null
                            ? `${r.activeAlloc.toFixed(0)}%`
                            : '-'}
                        </td>
                        <td className="py-1.5 px-2 text-center font-sans whitespace-nowrap">
                          <span
                            className={`px-1.5 py-0.5 text-[10px] rounded font-medium ${statusBadgeClass(r.displayStatus)}`}
                          >
                            {r.displayStatus}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* 第一层打分口径简明说明 */}
            <div className="mt-2.5 rounded-md bg-slate-50/90 border border-slate-100 px-2.5 py-2 text-[11px] text-slate-500 leading-relaxed space-y-0.5">
              <p>
                <b className="text-slate-600 font-medium">{activeLb}d / 15d</b>：近 {activeLb} / 15 交易日对数价线性加权（近期权重 1→2）回归年化斜率，要求{' '}
                <span className="font-mono text-slate-600">{activeLb}d &gt; 0</span> 且{' '}
                <span className="font-mono text-slate-600">15d ≥ 0</span>（国债除外）防阴跌。
              </p>
              <p>
                <b className="text-slate-600 font-medium">三态牛熊周期</b>：明确牛市与震荡/结构市第一层全员统一用{' '}
                <span className="font-mono text-slate-600">25d</span>；仅当沪深300与创业板同时跌破{' '}
                <span className="font-mono text-slate-600">MA60 &amp; MA120</span>{' '}
                进入全面深熊时，全员统一切换{' '}
                <span className="font-mono text-slate-600">20d</span>
                {regime && regime.hs300Price !== null && regime.cyPrice !== null
                  ? `（当前 300 ${regime.hs300BelowBoth ? '破' : '稳'}双均线 · 创业板 ${regime.cyBelowBoth ? '破' : '稳'}双均线）`
                  : ''}
                。
              </p>
              <p>
                <b className="text-slate-600 font-medium">R² 与风控</b>：{activeLb} 日趋势拟合平滑度（本版要求{' '}
                <span className="font-mono text-slate-600">
                  R² ≥ {version.params.r2Floor.toFixed(2)}
                </span>
                ），同时剔除近 3 日单日暴跌超动态阈值标的。
              </p>
              <p>
                <b className="text-slate-600 font-medium">本版得分</b>：
                <span className="font-mono text-slate-600">
                  {version.params.volTarget
                    ? `√目标仓位 × ${activeLb}d年化 / √有效波动`
                    : `${activeLb}d年化 / √有效波动`}
                </span>
                {version.params.volTarget
                  ? `（目标仓位 = min(100%, ${(version.params.volTarget * 100).toFixed(0)}% ÷ 有效波动)；波动超 ${(version.params.volTarget * 100).toFixed(0)}% 需缩仓，得分同步乘以 √目标仓位 反映缩仓后的实际组合贡献，分高者胜出）。`
                  : '（有效波动取近 10/20 日较大值，不限波动满仓进攻，分高者胜出）。'}
              </p>
            </div>
          </div>

          {/* 第二层：仅在均衡版 / 激进版（开启行业发现）时展示 */}
          {usesProxy && (
            <div className="pt-3 border-t border-slate-100">
              <div className="flex items-center justify-between flex-wrap gap-2 mb-2">
                <div>
                  <h3 className="font-semibold text-slate-800 text-sm">
                    第二层 · 动态行业子池（40日选强）
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    全市场 {meta.industryCount} 只纯行业 ETF · 120日相关性归属
                  </p>
                </div>
                <div className="flex items-center bg-slate-100 rounded-md p-0.5 flex-wrap">
                  {poolTabs.map((t) => {
                    const list =
                      t.key === 'wildcard'
                        ? dynamicPools?.wildcard?.items || []
                        : dynamicPools?.[t.key] || [];
                    const okCnt = list.filter((it) => it.status === '合格').length;
                    return (
                      <button
                        key={t.key}
                        type="button"
                        onClick={() => {
                          setActivePool(t.key);
                          setShowAllPool(false);
                        }}
                        className={`px-2 py-0.5 text-[11px] rounded transition-colors ${
                          effectivePoolKey === t.key
                            ? 'bg-white text-indigo-600 font-semibold shadow-xs'
                            : 'text-slate-500 hover:text-slate-700'
                        }`}
                      >
                        {t.label.replace('子池', '')}
                        <span className="text-[10px] ml-0.5 opacity-70">
                          ({okCnt})
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 移动端紧凑双行列表 */}
              <div className="sm:hidden divide-y divide-slate-100">
                {visiblePoolItems.map((it, idx) => {
                  const isWinner = idx === 0 && it.status === '合格';
                  return (
                    <div
                      key={`mp-${it.code}`}
                      className={`py-2 px-1.5 rounded ${isWinner ? 'bg-indigo-50/60' : ''}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1 min-w-0">
                          <span className="text-[10px] font-mono text-slate-400 w-3.5">
                            {idx + 1}
                          </span>
                          <span className="text-xs font-semibold text-slate-800 truncate">
                            {it.name}
                          </span>
                          <span className="text-[10px] font-mono text-slate-400">
                            {it.code}
                          </span>
                          {isWinner && (
                            <span className="px-1 text-[9px] rounded bg-indigo-600 text-white shrink-0">
                              首选
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-xs font-bold font-mono text-indigo-700">
                            {it.score40 !== null ? it.score40.toFixed(2) : '-'}
                          </span>
                          <span
                            className={`px-1.5 py-0.2 text-[10px] rounded font-medium ${statusBadgeClass(it.status)}`}
                          >
                            {it.status}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 mt-1 pl-4">
                        <span>
                          {it.price.toFixed(3)}{' '}
                          <span className={pctColor(it.changePct)}>
                            {signedPct(it.changePct, 2)}
                          </span>
                        </span>
                        <span className="flex items-center gap-2">
                          <span>
                            40d{' '}
                            <b className={`font-medium ${pctColor(it.ret40)}`}>
                              {signedPct(it.ret40, 1)}
                            </b>
                          </span>
                          <span>
                            R² {it.r2_40 !== null && it.r2_40 !== undefined ? it.r2_40.toFixed(2) : '-'}
                          </span>
                          <span>{it.avgMoneyYi.toFixed(1)}亿</span>
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* 桌面端表格 */}
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-1.5 px-2 text-left font-medium w-8">#</th>
                      <th className="py-1.5 px-2 text-left font-medium">行业 ETF</th>
                      <th className="py-1.5 px-2 text-right font-medium">现价 / 今日</th>
                      <th className="py-1.5 px-2 text-right font-medium">40日涨幅</th>
                      <th className="py-1.5 px-2 text-right font-medium">40日R²</th>
                      <th className="py-1.5 px-2 text-right font-medium">15日年化</th>
                      <th className="py-1.5 px-2 text-right font-medium">相关性</th>
                      <th className="py-1.5 px-2 text-right font-medium">均额(亿)</th>
                      <th className="py-1.5 px-2 text-right font-medium">40日得分</th>
                      <th className="py-1.5 px-2 text-center font-medium">状态</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {visiblePoolItems.map((it, idx) => {
                      const isWinner = idx === 0 && it.status === '合格';
                      return (
                        <tr
                          key={it.code}
                          className={
                            isWinner
                              ? 'bg-indigo-50/50'
                              : 'hover:bg-slate-50/70'
                          }
                        >
                          <td className="py-1.5 px-2 text-slate-400">{idx + 1}</td>
                          <td className="py-1.5 px-2 font-sans whitespace-nowrap">
                            <span className="font-semibold text-slate-800">
                              {it.name}
                            </span>
                            <span className="text-[11px] text-slate-400 font-mono ml-1.5">
                              {it.code}
                            </span>
                            {isWinner && (
                              <span className="ml-1.5 px-1.5 py-0.2 text-[10px] rounded bg-indigo-600 text-white font-medium">
                                首选
                              </span>
                            )}
                            {it.isFallback && (
                              <span className="ml-1.5 px-1.5 py-0.2 text-[10px] rounded bg-slate-200 text-slate-600">
                                兜底
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 px-2 text-right whitespace-nowrap">
                            <span className="text-slate-700">
                              {it.price.toFixed(3)}
                            </span>
                            <span
                              className={`ml-1.5 text-[11px] ${pctColor(it.changePct)}`}
                            >
                              {signedPct(it.changePct, 2)}
                            </span>
                          </td>
                          <td className={`py-1.5 px-2 text-right ${pctColor(it.ret40)}`}>
                            {signedPct(it.ret40, 1)}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-600">
                            {it.r2_40 !== null && it.r2_40 !== undefined ? it.r2_40.toFixed(2) : '-'}
                          </td>
                          <td className={`py-1.5 px-2 text-right ${pctColor(it.ann15)}`}>
                            {signedPct(it.ann15, 1)}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-600">
                            {it.corr120 !== null ? it.corr120.toFixed(2) : '-'}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-600">
                            {it.avgMoneyYi.toFixed(2)}
                          </td>
                          <td className="py-1.5 px-2 text-right font-bold text-indigo-700">
                            {it.score40 !== null ? it.score40.toFixed(3) : '-'}
                          </td>
                          <td className="py-1.5 px-2 text-center font-sans whitespace-nowrap">
                            <span
                              className={`px-1.5 py-0.5 text-[10px] rounded font-medium ${statusBadgeClass(it.status)}`}
                            >
                              {it.status}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <p className="mt-2 text-[11px] text-slate-400 leading-relaxed">
                口径说明：<span className="font-mono text-slate-500">40d</span> 为近 40 交易日涨幅，
                <span className="font-mono text-slate-500">40日得分 = 40d涨幅 / √(40日年化波动)</span>
                （需同时满足 40日 R² ≥ {(version.params.proxyR2Floor ?? 0.15).toFixed(2)} 防脉冲杂波、15d ≥ 0、近 3 日无单日跌超 -5% 且近 5 日均额 ≥ 3000 万）。
              </p>

              {poolItems.length > 6 && (
                <div className="mt-2 text-center">
                  <button
                    type="button"
                    onClick={() => setShowAllPool((s) => !s)}
                    className="text-xs text-indigo-600 hover:text-indigo-700 inline-flex items-center gap-0.5"
                  >
                    {showAllPool ? (
                      <>
                        收起子池 <ChevronUp className="w-3.5 h-3.5" />
                      </>
                    ) : (
                      <>
                        查看全部 {poolItems.length} 只候选{' '}
                        <ChevronDown className="w-3.5 h-3.5" />
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* ==================== 3. 历史回测（非实时 · 截至昨日收盘） ==================== */}
      <Card className="py-0 gap-0 bg-white border border-slate-200 shadow-sm">
        <CardContent className="p-3 sm:p-4">
          {/* 标题 + 控制栏 */}
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              <Activity className="w-4 h-4 text-indigo-600" />
              <h3 className="font-semibold text-slate-800 text-sm">
                历史回测
              </h3>
              <span className="px-1.5 py-0.5 text-[10px] sm:text-[11px] rounded bg-slate-100 text-slate-500">
                截至 {meta.backtestAsOf.slice(5)} 收盘
              </span>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setCompareAll((c) => !c)}
                className={`px-2 py-0.5 text-[11px] rounded border transition-colors ${
                  compareAll
                    ? 'bg-indigo-50 border-indigo-200 text-indigo-700 font-medium'
                    : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50'
                }`}
              >
                {compareAll ? '✓ 三版' : '+ 三版'}
              </button>
              <div className="flex items-center bg-slate-100 rounded-md p-0.5">
                {RANGE_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setRange(opt.key)}
                    className={`px-2 py-0.5 text-[11px] rounded transition-colors ${
                      range === opt.key
                        ? 'bg-white text-indigo-600 font-semibold shadow-xs'
                        : 'text-slate-500 hover:text-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 6 项核心 KPI（移动端 3×2 紧凑排布） */}
          {stats && (
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 mb-2.5">
              <div className={`rounded-lg p-2 text-center ${theme.softBg}`}>
                <p className="text-[10px] text-slate-500">
                  {RANGE_LABELS[range]}收益
                </p>
                <p
                  className={`text-sm sm:text-base font-bold font-mono ${pctColor(stats.totalReturn)}`}
                >
                  {signedPct(stats.totalReturn, 1)}
                </p>
                <p className="text-[10px] text-slate-400">
                  300 {signedPct(stats.benchReturn, 0)}
                </p>
              </div>
              <div className="bg-slate-50 rounded-lg p-2 text-center">
                <p className="text-[10px] text-slate-500">年化收益</p>
                <p
                  className={`text-sm sm:text-base font-bold font-mono ${pctColor(stats.cagr)}`}
                >
                  {signedPct(stats.cagr, 1)}
                </p>
                <p className="text-[10px] text-slate-400">CAGR</p>
              </div>
              <div className="bg-slate-50 rounded-lg p-2 text-center">
                <p className="text-[10px] text-slate-500">夏普比率</p>
                <p className="text-sm sm:text-base font-bold font-mono text-indigo-600">
                  {stats.sharpe.toFixed(2)}
                </p>
                <p className="text-[10px] text-slate-400">Rf 4%</p>
              </div>
              <div className="bg-slate-50 rounded-lg p-2 text-center">
                <p className="text-[10px] text-slate-500">最大回撤</p>
                <p className="text-sm sm:text-base font-bold font-mono text-emerald-600">
                  {stats.maxDrawdown.toFixed(1)}%
                </p>
                <p
                  className="text-[10px] text-slate-400 truncate"
                  title={`${stats.mddStart} ~ ${stats.mddEnd}`}
                >
                  {stats.mddStart.slice(2, 7)}~{stats.mddEnd.slice(2, 7)}
                </p>
              </div>
              <div className="bg-slate-50 rounded-lg p-2 text-center">
                <p className="text-[10px] text-slate-500">年化波动</p>
                <p className="text-sm sm:text-base font-bold font-mono text-slate-700">
                  {stats.volatility.toFixed(1)}%
                </p>
                <p className="text-[10px] text-slate-400">
                  {version.params.volTarget
                    ? `目标${(version.params.volTarget * 100).toFixed(0)}%`
                    : '不控波'}
                </p>
              </div>
              <div className="bg-slate-50 rounded-lg p-2 text-center">
                <p className="text-[10px] text-slate-500">调仓次数</p>
                <p className="text-sm sm:text-base font-bold font-mono text-slate-700">
                  {stats.rebalanceCount}
                </p>
                <p className="text-[10px] text-slate-400">
                  胜率 {stats.winDayRate.toFixed(0)}%
                </p>
              </div>
            </div>
          )}

          {/* 净值曲线 */}
          <div className="h-[205px] sm:h-[245px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={chartData}
                margin={{ top: 8, right: 10, left: 0, bottom: 2 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                <XAxis
                  dataKey="day"
                  ticks={xTicks}
                  minTickGap={16}
                  tickFormatter={(v: string) =>
                    range === '1y' ? v.slice(5) : v.slice(0, 4)
                  }
                  tick={{ fontSize: 11, fill: '#94a3b8' }}
                  axisLine={{ stroke: '#e2e8f0' }}
                  tickLine={false}
                />
                <YAxis
                  domain={yReturnDomain}
                  tickFormatter={(v: number) =>
                    `${v >= 0 ? '+' : ''}${Math.round(v)}%`
                  }
                  tick={{ fontSize: 11, fill: '#94a3b8' }}
                  axisLine={false}
                  tickLine={false}
                  width={54}
                />
                <Tooltip
                  content={
                    <CustomCurveTooltip
                      selectedKey={version.key}
                      compareAll={compareAll}
                    />
                  }
                />
                <ReferenceLine
                  y={0}
                  stroke="#cbd5e1"
                  strokeDasharray="3 3"
                />
                <Line
                  type="monotone"
                  dataKey="hs300Ret"
                  stroke="#94a3b8"
                  strokeWidth={1.5}
                  strokeDasharray="4 4"
                  dot={false}
                  isAnimationActive={false}
                />
                {(compareAll || version.key === 'conservative') && (
                  <Line
                    type="monotone"
                    dataKey="conservativeRet"
                    stroke={VERSION_THEME.conservative.color}
                    strokeWidth={version.key === 'conservative' ? 2.5 : 1.4}
                    strokeOpacity={version.key === 'conservative' ? 1 : 0.55}
                    dot={false}
                    isAnimationActive={false}
                  />
                )}
                {(compareAll || version.key === 'balanced') && (
                  <Line
                    type="monotone"
                    dataKey="balancedRet"
                    stroke={VERSION_THEME.balanced.color}
                    strokeWidth={version.key === 'balanced' ? 2.5 : 1.4}
                    strokeOpacity={version.key === 'balanced' ? 1 : 0.55}
                    dot={false}
                    isAnimationActive={false}
                  />
                )}
                {(compareAll || version.key === 'aggressive') && (
                  <Line
                    type="monotone"
                    dataKey="aggressiveRet"
                    stroke={VERSION_THEME.aggressive.color}
                    strokeWidth={version.key === 'aggressive' ? 2.5 : 1.4}
                    strokeOpacity={version.key === 'aggressive' ? 1 : 0.55}
                    dot={false}
                    isAnimationActive={false}
                  />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          {/* 精简图例 */}
          <div className="flex flex-wrap items-center gap-3 mt-1 text-[11px] text-slate-500">
            {(compareAll ? versions : [version]).map((v) => (
              <span key={v.key} className="flex items-center gap-1.5">
                <span
                  className="w-2.5 h-2.5 rounded-full inline-block"
                  style={{ backgroundColor: VERSION_THEME[v.key].color }}
                />
                <span
                  className={
                    v.key === version.key ? 'font-semibold text-slate-700' : ''
                  }
                >
                  {v.name}
                </span>
              </span>
            ))}
            <span className="flex items-center gap-1.5 text-slate-400">
              <span className="w-3.5 border-t-2 border-dashed border-slate-400 inline-block" />
              沪深300
            </span>
          </div>

          {/* 底部紧凑三合一子标签：分年度收益 / 近期调仓 / 参数与含义 */}
          <div className="mt-3 pt-3 border-t border-slate-100">
            <div className="flex items-center justify-between flex-wrap gap-2 mb-2.5">
              <div className="flex items-center bg-slate-100 rounded-md p-0.5">
                <button
                  type="button"
                  onClick={() => setDetailTab('yearly')}
                  className={`px-2.5 py-1 text-xs rounded transition-colors ${
                    detailTab === 'yearly'
                      ? 'bg-white text-indigo-600 font-semibold shadow-xs'
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  分年度表现
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab('trades')}
                  className={`px-2.5 py-1 text-xs rounded transition-colors ${
                    detailTab === 'trades'
                      ? 'bg-white text-indigo-600 font-semibold shadow-xs'
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  近期调仓 ({trades.length})
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab('params')}
                  className={`px-2.5 py-1 text-xs rounded transition-colors ${
                    detailTab === 'params'
                      ? 'bg-white text-indigo-600 font-semibold shadow-xs'
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  本版参数说明
                </button>
              </div>
              {detailTab === 'trades' && trades.length > 6 && (
                <button
                  type="button"
                  onClick={() => setShowAllTrades((s) => !s)}
                  className="text-xs text-indigo-600 hover:text-indigo-700 flex items-center gap-0.5"
                >
                  {showAllTrades ? (
                    <>
                      收起 <ChevronUp className="w-3.5 h-3.5" />
                    </>
                  ) : (
                    <>
                      展开全部 {trades.length} 笔{' '}
                      <ChevronDown className="w-3.5 h-3.5" />
                    </>
                  )}
                </button>
              )}
            </div>

            {detailTab === 'yearly' && (
              <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-7 gap-1.5">
                {yearlyList.map((y) => (
                  <div
                    key={y.year}
                    className="bg-slate-50 border border-slate-100 rounded-lg p-1.5 sm:p-2 text-center font-mono"
                  >
                    <p className="text-[10px] font-semibold text-slate-500">
                      {y.year}
                    </p>
                    <p className={`text-xs sm:text-sm font-bold mt-0.5 ${pctColor(y.ret)}`}>
                      {signedPct(y.ret, 1)}
                    </p>
                    <p className="text-[10px] text-slate-400">
                      撤 {y.mdd.toFixed(1)}%
                    </p>
                    {y.benchRet !== null && (
                      <p className="text-[10px] text-slate-400 hidden sm:block">
                        300 {signedPct(y.benchRet, 0)}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {detailTab === 'trades' && (
              <>
                {/* 移动端无横向滚动紧凑列表 */}
                <div
                  className={`sm:hidden divide-y divide-slate-100 ${
                    showAllTrades ? 'max-h-[520px] overflow-y-auto pr-1' : ''
                  }`}
                >
                  {visibleTrades.map((t, i) => (
                    <div key={`m-${t.date}-${i}`} className="py-2 text-xs space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span className="font-mono text-[11px] text-slate-500 shrink-0">
                            {t.date}
                          </span>
                          {t.isOpen ? (
                            <span className="px-1 py-0.2 text-[9px] rounded bg-indigo-50 text-indigo-600 font-medium shrink-0">
                              持有中{t.holdDays ? `·${t.holdDays}日` : ''}
                            </span>
                          ) : t.holdDays !== undefined ? (
                            <span className="text-[10px] font-mono text-slate-400 shrink-0">
                              持{t.holdDays}日
                            </span>
                          ) : null}
                        </span>
                        <span
                          className={`font-mono text-xs font-bold shrink-0 ${
                            t.isOpen && t.holdDays === 0
                              ? 'text-slate-400 font-normal'
                              : pctColor(t.returnPct)
                          }`}
                        >
                          {t.isOpen && t.holdDays === 0
                            ? '今日新仓'
                            : signedPct(t.returnPct, 2)}
                        </span>
                      </div>
                      <p className="text-[11px] font-medium text-slate-700 truncate">
                        {t.target}
                      </p>
                      <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[11px]">
                        {t.sold.length > 0 && (
                          <span className="text-emerald-700">
                            卖：{t.sold.join('、')}
                          </span>
                        )}
                        {t.bought.length > 0 && (
                          <span className="text-red-600">
                            买：{t.bought.join('、')}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                {/* 桌面端表格 */}
                <div
                  className={`hidden sm:block overflow-x-auto ${
                    showAllTrades ? 'max-h-[520px] overflow-y-auto' : ''
                  }`}
                >
                  <table className="w-full text-xs border-collapse">
                    <thead className={showAllTrades ? 'sticky top-0 bg-white z-10' : ''}>
                      <tr className="border-b border-slate-200 text-slate-400 text-left">
                        <th className="py-1.5 px-2 font-medium w-24">日期</th>
                        <th className="py-1.5 px-2 font-medium">卖出 / 减仓</th>
                        <th className="py-1.5 px-2 font-medium">买入 / 加仓</th>
                        <th className="py-1.5 px-2 font-medium">调仓后组合</th>
                        <th className="py-1.5 px-2 font-medium text-right whitespace-nowrap">本段收益</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {visibleTrades.map((t, i) => (
                        <tr key={`${t.date}-${i}`} className="hover:bg-slate-50/70">
                          <td className="py-1.5 px-2 font-mono text-slate-600 whitespace-nowrap">
                            {t.date}
                          </td>
                          <td className="py-1.5 px-2 text-emerald-700">
                            {t.sold.length ? t.sold.join('、') : '-'}
                          </td>
                          <td className="py-1.5 px-2 text-red-600">
                            {t.bought.length ? t.bought.join('、') : '-'}
                          </td>
                          <td className="py-1.5 px-2 text-slate-600 font-medium">
                            {t.target}
                          </td>
                          <td
                            className="py-1.5 px-2 text-right font-mono whitespace-nowrap"
                            title={
                              t.endDate
                                ? `${t.date} ~ ${t.endDate}（共 ${t.holdDays ?? 0} 个交易日）`
                                : undefined
                            }
                          >
                            <span
                              className={
                                t.isOpen && t.holdDays === 0
                                  ? 'text-slate-400 font-sans text-[11px]'
                                  : `font-bold ${pctColor(t.returnPct)}`
                              }
                            >
                              {t.isOpen && t.holdDays === 0
                                ? '今日新仓'
                                : signedPct(t.returnPct, 2)}
                            </span>
                            {t.isOpen ? (
                              <span className="ml-1.5 px-1 py-0.2 text-[10px] font-sans rounded bg-indigo-50 text-indigo-600 font-medium">
                                持有中
                              </span>
                            ) : t.holdDays !== undefined ? (
                              <span className="ml-1.5 text-[10px] text-slate-400">
                                {t.holdDays}日
                              </span>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-2 flex-wrap">
                  <p className="text-[11px] text-slate-400">
                    本段收益指该次调仓后的组合持有至下次调仓（最新一笔截至最新收盘日）的区间收益率（最多保留近 100 笔）。
                  </p>
                  {showAllTrades && trades.length > 6 && (
                    <button
                      type="button"
                      onClick={() => setShowAllTrades(false)}
                      className="text-xs text-indigo-600 hover:text-indigo-700 inline-flex items-center gap-0.5 shrink-0"
                    >
                      收起 <ChevronUp className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </>
            )}

            {detailTab === 'params' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {version.paramsDoc.map((pd) => (
                  <div
                    key={pd.label}
                    className="bg-slate-50 border border-slate-100 rounded-lg p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-xs font-semibold text-slate-700">
                        {pd.label}
                      </span>
                      <span
                        className={`text-[11px] font-mono font-semibold px-1.5 py-0.2 rounded ${theme.softBg} ${theme.text}`}
                      >
                        {pd.value}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-relaxed">
                      {pd.meaning}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 回测口径说明 */}
          <div className="mt-3 pt-2 border-t border-slate-100 flex items-start gap-1.5 text-[11px] text-slate-400">
            <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <p className="leading-relaxed">{meta.backtestNote}</p>
          </div>

          {/* 数据源底栏 */}
          <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>数据源：{meta.dataSource}</span>
            <span>计算耗时 {(meta.costMs / 1000).toFixed(2)}s</span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
