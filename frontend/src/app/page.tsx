'use client';

import { useState, useEffect, useRef } from 'react';
import { getETFStrategy, getOversoldStrategy, getMeanReversionStrategy, getMa200TrendStrategy, getCybDividendStrategy, getNationalTeam, getAiRotationStrategy, getEtfConfigs, updateEtfConfig, createEtfConfig, deleteEtfConfig, type EtfConfig, type MeanReversionETF, type MeanReversionResponse, type Ma200TrendResponse, type CybDividendResponse, type NationalTeamResponse, type AiRotationResponse } from '@/lib/api';
import Ma200TrendCard from '@/components/ma200-trend-card';
import CybDividendCard from '@/components/cyb-dividend-card';
import NationalTeamCard from '@/components/national-team-card';
import AiRotationCard, { type AiRotationVersionKey } from '@/components/ai-rotation-card';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { RefreshCw, Plus, Pencil, Trash2, Shield, ChevronDown, Layers } from 'lucide-react';

type StrategyType = 'rotation' | 'aiRotation' | 'oversold' | 'meanReversion' | 'ma200Trend' | 'cybDividend' | 'nationalTeam';

// 趋势轮动ETF数据
interface DailySnapshot {
  day: string;
  price: number;
  change: number;
  score: number;
  rSquared: number;
  annualReturn: number;
}

interface RotationETF {
  code: string;
  name: string;
  /** 是否在「建议持仓」候选池内（城投债/纳指/黄金/创业板/科创50/科创100/科创200）。
   *  池外标的照常展示分数，但不参与推荐。 */
  recommendable?: boolean;
  score: number;
  estimatedScore: number;  // 预估动量得分
  rSquared: number;
  annualReturn: number;     // 年化收益率（收益得分）
  estimatedAnnReturn: number;  // 预估收益得分
  price: number;
  todayChange: number;
  status: string;
  ma10: number | null;
  ma20: number | null;
  belowMa10: boolean;
  belowMa20: boolean;
  eneUpper: number | null;
  eneLower: number | null;
  eneDistUpper: number | null;
  eneDistLower: number | null;
  eneWarnUpper: boolean;
  eneWarnLower: boolean;
  atr20: number | null;
  fiveDayHigh: number | null;
  atrTwoSupport: number | null;
  atrDistance: number | null;
  atrAlarm: boolean;
  atrThreeSupport?: number | null;
  atrThreeDistance?: number | null;
  atrThreeAlarm?: boolean;
  dailyHistory: DailySnapshot[];
}

// 超跌策略ETF数据
interface OversoldTrade {
  date: string;
  buy: number;
  maxRet: number | null;
  day: number | null;
  maxDate: string | null;
  pending?: boolean;
  elapsed?: number | null;
}

interface OversoldBacktest {
  years: number;
  count: number;
  pendingCount?: number;
  winRate: number | null;
  avgMax: number | null;
  medianMax: number | null;
  bestMax: number | null;
  worstMax: number | null;
  byDay: { day: number; count: number; avg: number }[];
  /** 全部触发明细，按日期倒序 */
  trades: OversoldTrade[];
}

interface OversoldETF {
  code: string;
  name: string;
  currentPrice: number;
  todayChange: number;
  ma10: number;
  lowerBand: number;
  distanceToLower: number;
  /** ATR(20)：20 日平均真实波幅，加仓/止盈的 1ATR 基准 */
  atr20?: number | null;
  /** ATR(20) 占当前价格的百分比 */
  atr20Pct?: number | null;
  avgMoney: number;
  bt?: OversoldBacktest | null;
}

interface RotationResponse {
  code: number;
  data: {
    etfs: RotationETF[];
    recommend: string | null;
    recommendCode: string | null;
    timestamp: string;
    dataSource: string;
    summary: {
      total: number;
      recommended: number;
      qualified?: number;
      minAnnReturn?: number;
      topPick: string;
      recommendable?: number;
    };
  };
  message: string;
}

interface OversoldResponse {
  code: number;
  data: {
    /** 兼容字段：全局最接近 ENE 下轨的 10 只 */
    etfs: OversoldETF[];
    /** 宽基 / 商品 / 债券 */
    broad: OversoldETF[];
    /** 行业 / 概念 */
    sector: OversoldETF[];
    recommend: string[];
    timestamp: string;
    dataSource: string;
    summary: {
      total: number;
      analyzed: number;
      broadTotal: number;
      sectorTotal: number;
    };
  };
  message: string;
}

// 趋势轮动卡片 - 按参考图设计
function RotationCard({ etf, rank }: { etf: RotationETF; rank: number }) {
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  // 操作标签：清仓 > 警戒 > 加仓（优先级）
  // 清仓：跌幅拦截状态；警戒：跌破20日线或ENE上轨或ATR止盈或收益得分超过3
  const actionTag = etf.status.includes('拦截') ? '清仓' : etf.belowMa20 || etf.eneWarnUpper || etf.atrAlarm || (etf.annualReturn ?? 0) > 3.0 ? '警戒' : etf.eneWarnLower ? '加仓' : null;
  const actionTagColor = actionTag === '清仓' ? 'bg-red-500' : actionTag === '警戒' ? 'bg-amber-500' : 'bg-emerald-500';

  const isWarning = etf.status.includes('拦截') || etf.status.includes('过低');

  return (
    <Card className={`mb-3 bg-white border ${isWarning ? 'border-red-400 bg-red-50' : 'border-slate-200'} shadow-sm hover:shadow-md transition-shadow`}>
      <CardContent className="p-4">
        {/* 顶部：序号、名称、代码、状态 */}
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <span className="text-lg font-bold text-slate-500">#{rank}</span>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-semibold text-slate-800">{etf.name}</span>
                <span className="text-xs text-slate-400">{etf.code}</span>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {etf.recommendable === false && (
              <span
                className="px-2 py-0.5 text-xs font-medium bg-slate-100 text-slate-500 rounded ring-1 ring-slate-200"
                title="不在建议持仓候选池内，分数仅供参考"
              >
                仅参考
              </span>
            )}
            {actionTag && (
              <span className={`px-2 py-0.5 text-xs font-medium ${actionTagColor} text-white rounded`}>
                {actionTag}
              </span>
            )}
            {etf.status === '正常' ? (
              <span className="px-2 py-0.5 text-xs font-medium bg-emerald-500 text-white rounded">
                正常
              </span>
            ) : (
              <span className="px-2 py-0.5 text-xs font-medium bg-amber-500 text-white rounded">
                {etf.status}
              </span>
            )}
          </div>
        </div>

        {/* 日期切换：最近10个交易日 */}
        {etf.dailyHistory && etf.dailyHistory.length > 0 && (
          <div className="mb-3">
            <div className="flex items-center gap-1 overflow-x-auto pb-1">
              {etf.dailyHistory.map((d, i) => (
                <button
                  key={d.day}
                  onClick={() => setSelectedDay(selectedDay === i ? null : i)}
                  className={`px-2 py-1 text-xs rounded whitespace-nowrap shrink-0 transition-colors ${
                    selectedDay === i
                      ? 'bg-blue-500 text-white'
                      : i === 0
                      ? 'bg-blue-100 text-blue-700 font-medium'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {d.day.slice(5)}
                </button>
              ))}
            </div>
            {selectedDay !== null && (
              <div className="mt-2 p-2 bg-blue-50 rounded border border-blue-200 text-xs">
                <div className="flex items-center gap-3 mb-1.5">
                  <span className="font-medium text-blue-800">{etf.dailyHistory[selectedDay].day} 快照</span>
                  <span className="text-blue-600">价: {(etf.dailyHistory[selectedDay]?.price ?? 0).toFixed(3)}</span>
                  <button onClick={() => setSelectedDay(null)} className="ml-auto text-blue-500 hover:text-blue-700">返回当前</button>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div><span className="text-slate-500">收益</span> <span className="font-medium">{(etf.dailyHistory[selectedDay].annualReturn ?? 0).toFixed(4)}</span></div>
                  <div><span className="text-slate-500">得分</span> <span className="font-medium">{(etf.dailyHistory[selectedDay].score ?? 0).toFixed(4)}</span></div>
                  <div><span className="text-slate-500">R²</span> <span className="font-medium">{(etf.dailyHistory[selectedDay].rSquared ?? 0).toFixed(3)}</span></div>
                  <div><span className="text-slate-500">涨跌幅</span> <span className={`font-medium ${(etf.dailyHistory[selectedDay].change ?? 0) >= 0 ? 'text-red-500' : 'text-emerald-500'}`}>{etf.dailyHistory[selectedDay].change > 0 ? '+' : ''}{(etf.dailyHistory[selectedDay].change ?? 0).toFixed(2)}%</span></div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 核心指标：四个小卡片 */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4">
          {/* 收益得分（年化收益率） */}
          <div className="bg-blue-50 rounded-lg p-3 text-center">
            <p className="text-xs text-slate-500 mb-1">收益得分</p>
            <p className={`text-xl font-bold ${(etf.annualReturn ?? 0) >= 0 ? 'text-blue-600' : 'text-red-500'}`}>
              {(etf.annualReturn ?? 0).toFixed(4)}
            </p>
            <p className={`text-xs font-medium mt-1 ${(etf.annualReturn ?? 0) >= 0 ? 'text-blue-500' : 'text-red-400'}`}>
              预 {((etf.estimatedAnnReturn) ?? 0).toFixed(4)}
            </p>
          </div>
          {/* 动量得分 */}
          <div className="bg-emerald-50 rounded-lg p-3 text-center">
            <p className="text-xs text-slate-500 mb-1">动量得分</p>
            <p className={`text-xl font-bold ${(etf.score ?? 0) >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
              {(etf.score ?? 0).toFixed(4)}
            </p>
            <p className={`text-xs font-medium mt-1 ${(etf.estimatedScore ?? 0) >= 0 ? 'text-emerald-500' : 'text-red-400'}`}>
              预 {((etf.estimatedScore) ?? etf.score ?? 0).toFixed(4)}
            </p>
          </div>
          {/* 稳定性 R² */}
          <div className="bg-purple-50 rounded-lg p-3 text-center">
            <p className="text-xs text-slate-500 mb-1">稳定性(R²)</p>
            <p className="text-xl font-bold text-purple-600">
              {(etf.rSquared ?? 0).toFixed(3)}
            </p>
          </div>
          {/* 当前价格 */}
          <div className="bg-orange-50 rounded-lg p-3 text-center">
            <p className="text-xs text-slate-500 mb-1">当前价格</p>
            <p className="text-xl font-bold text-orange-500">
              {(etf.price ?? 0).toFixed(3)}
            </p>
          </div>
        </div>

        {/* 今日涨跌幅 */}
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-slate-700">今日涨跌幅</span>
          <span className={`text-base font-bold ${etf.todayChange >= 0 ? 'text-red-500' : 'text-emerald-500'}`}>
            {etf.todayChange >= 0 ? '+' : ''}{etf.todayChange}%
          </span>
        </div>

        {/* 均线 */}
        <div className="flex items-center justify-between mt-2 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-3 text-xs">
            <span className="text-slate-500">MA10</span>
            <span className={`font-semibold ${etf.belowMa10 ? 'text-red-500' : 'text-slate-700'}`}>
              {etf.ma10 != null ? etf.ma10.toFixed(3) : '-'}
            </span>
            {etf.belowMa10 && <span className="text-red-400">⚠️ 低于MA10</span>}
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span className="text-slate-500">MA20</span>
            <span className={`font-semibold ${etf.belowMa20 ? 'text-red-500' : 'text-slate-700'}`}>
              {etf.ma20 != null ? etf.ma20.toFixed(3) : '-'}
            </span>
            {etf.belowMa20 && <span className="text-red-400">⚠️ 低于MA20</span>}
          </div>
        </div>

        {/* ENE 轨道 */}
        <div className="mt-2 pt-2 border-t border-slate-100">
          <div className="grid grid-cols-2 gap-2">
            <div className={`rounded-lg p-2 text-center ${etf.eneWarnUpper ? 'bg-red-50 ring-1 ring-red-300' : 'bg-slate-50'}`}>
              <p className="text-xs text-slate-500 mb-1">ENE上轨</p>
              <p className="text-base font-bold text-red-500">
                {etf.eneUpper != null ? etf.eneUpper.toFixed(3) : '-'}
              </p>
              {etf.eneDistUpper != null && (
                <p className={`text-xs font-medium mt-0.5 ${etf.eneWarnUpper ? 'text-red-500' : 'text-slate-400'}`}>
                  距上轨 {etf.eneDistUpper > 0 ? '+' : ''}{etf.eneDistUpper}%
                  {etf.eneWarnUpper && ' ⚠️触轨'}
                </p>
              )}
            </div>
            <div className={`rounded-lg p-2 text-center ${etf.eneWarnLower ? 'bg-emerald-50 ring-1 ring-emerald-300' : 'bg-slate-50'}`}>
              <p className="text-xs text-slate-500 mb-1">ENE下轨</p>
              <p className="text-base font-bold text-emerald-600">
                {etf.eneLower != null ? etf.eneLower.toFixed(3) : '-'}
              </p>
              {etf.eneDistLower != null && (
                <p className={`text-xs font-medium mt-0.5 ${etf.eneWarnLower ? 'text-emerald-600' : 'text-slate-400'}`}>
                  距下轨 {etf.eneDistLower > 0 ? '+' : ''}{etf.eneDistLower}%
                  {etf.eneWarnLower && ' 💎超跌'}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* ATR 风控 */}
        {etf.atr20 != null && (
          <div className="border-t border-slate-100 pt-2 mt-2">
            <div className="grid grid-cols-4 gap-2">
              <div className="rounded-lg bg-slate-50 p-2 text-center">
                <p className="text-xs text-slate-500 mb-1">ATR20</p>
                <p className="text-sm font-semibold text-slate-700">{etf.atr20.toFixed(4)}</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-2 text-center">
                <p className="text-xs text-slate-500 mb-1">5日最高</p>
                <p className="text-sm font-semibold text-slate-700">{etf.fiveDayHigh?.toFixed(3)}</p>
              </div>
              <div className={`rounded-lg p-2 text-center ${etf.atrAlarm ? 'bg-red-50 ring-1 ring-red-300' : 'bg-slate-50'}`}>
                <p className="text-xs text-slate-500 mb-1">2倍ATR支撑</p>
                <p className="text-sm font-semibold text-slate-700">{etf.atrTwoSupport?.toFixed(3)}</p>
                {etf.atrDistance != null && (
                  <p className={`text-xs font-medium mt-0.5 ${etf.atrAlarm ? 'text-red-600' : 'text-emerald-600'}`}>
                    {etf.atrAlarm ? '⚠️ 已跌破' : '↗ 支撑上'}{' '}
                    <span className={etf.atrAlarm ? 'text-red-500' : 'text-emerald-500'}>
                      {etf.atrDistance >= 0 ? '+' : ''}{(etf.atrDistance ?? 0).toFixed(2)}%
                    </span>
                  </p>
                )}
              </div>
              <div className={`rounded-lg p-2 text-center ${etf.atrThreeAlarm ? 'bg-red-50 ring-1 ring-red-300' : 'bg-slate-50'}`}>
                <p className="text-xs text-slate-500 mb-1">3倍ATR支撑</p>
                <p className="text-sm font-semibold text-slate-700">
                  {etf.atrThreeSupport != null ? etf.atrThreeSupport.toFixed(3) : '-'}
                </p>
                {etf.atrThreeDistance != null && (
                  <p className={`text-xs font-medium mt-0.5 ${etf.atrThreeAlarm ? 'text-red-600' : 'text-emerald-600'}`}>
                    {etf.atrThreeAlarm ? '⚠️ 已跌破' : '↗ 支撑上'}{' '}
                    <span className={etf.atrThreeAlarm ? 'text-red-500' : 'text-emerald-500'}>
                      {etf.atrThreeDistance >= 0 ? '+' : ''}{(etf.atrThreeDistance ?? 0).toFixed(2)}%
                    </span>
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        </CardContent>
    </Card>
  );
}

// 超跌策略卡片
function OversoldCard({ etf, rank }: { etf: OversoldETF; rank: number }) {
  const isNearLower = etf.distanceToLower < 5;
  const [btOpen, setBtOpen] = useState(false);
  const bt = etf.bt;
  const doneCount = bt?.count ?? 0;
  // 还没走满 T+3 的记录也要显示出来，但不算进胜率/均值
  const pendCount = bt?.pendingCount ?? 0;
  const hasBt = !!bt && (doneCount > 0 || pendCount > 0);

  return (
    <Card className={`mb-3 bg-white border ${isNearLower ? 'border-amber-300 shadow-md' : 'border-slate-200 shadow-sm'} hover:shadow-md transition-shadow`}>
      <CardContent className="p-4">
        {/* 顶部 */}
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <span className="text-lg font-bold text-slate-500">#{rank}</span>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-semibold text-slate-800">{etf.name}</span>
                <span className="text-xs text-slate-400">{etf.code}</span>
              </div>
            </div>
          </div>
          {isNearLower ? (
            <span className="px-2 py-0.5 text-xs font-medium bg-amber-500 text-white rounded">
              接近下轨
            </span>
          ) : (
            <span className="px-2 py-0.5 text-xs font-medium bg-slate-100 text-slate-500 rounded">
              观察中
            </span>
          )}
        </div>

        {/* 核心指标 */}
        <div className="grid grid-cols-3 gap-2 mb-3">
          <div className="bg-orange-50 rounded-lg p-3">
            <p className="text-xs text-slate-500 mb-1">当前价格</p>
            <p className="text-xl font-bold text-orange-500">{(etf.currentPrice ?? 0).toFixed(3)}</p>
          </div>
          <div className="bg-slate-50 rounded-lg p-3">
            <p className="text-xs text-slate-500 mb-1">今日涨跌幅</p>
            <p className={`text-xl font-bold ${(etf.todayChange ?? 0) >= 0 ? 'text-red-500' : 'text-emerald-500'}`}>
              {(etf.todayChange ?? 0) >= 0 ? '+' : ''}{(etf.todayChange ?? 0).toFixed(2)}%
            </p>
          </div>
          <div className="bg-emerald-50 rounded-lg p-3">
            <p className="text-xs text-slate-500 mb-1">ENE下轨</p>
            <p className="text-xl font-bold text-emerald-600">{(etf.lowerBand ?? 0).toFixed(3)}</p>
          </div>
        </div>

        {/* 辅助数据 */}
        <div className="grid grid-cols-3 gap-2">
          <div className="bg-slate-50 rounded-lg p-3">
            <p className="text-xs text-slate-500 mb-1">10日均线</p>
            <p className="text-base font-semibold text-slate-700">{(etf.ma10 ?? 0).toFixed(3)}</p>
          </div>
          <div className="bg-slate-50 rounded-lg p-3">
            <p className="text-xs text-slate-500 mb-1">距ENE下轨</p>
            <p className={`text-base font-semibold ${isNearLower ? 'text-amber-500' : 'text-slate-700'}`}>
              {(etf.distanceToLower ?? 0).toFixed(2)}%
            </p>
          </div>
          <div className="bg-slate-50 rounded-lg p-3" title="ATR(20) = 近 20 个交易日真实波幅的均值，加仓与止盈的 1ATR 都按它算">
            <p className="text-xs text-slate-500 mb-1">ATR(20)</p>
            <p className="text-base font-semibold text-slate-700">
              {etf.atr20 != null ? etf.atr20.toFixed(4) : '—'}
              {etf.atr20Pct != null && (
                <span className="ml-1.5 text-xs font-normal text-slate-400">
                  ≈{etf.atr20Pct.toFixed(2)}%
                </span>
              )}
            </p>
          </div>
        </div>

        {/* 近 3 年超跌回溯：T 日碰下轨买入 → T+1~T+3 盘中最大收益 */}
        {bt && (
          <div className="mt-3 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setBtOpen((v) => !v)}
              className="w-full flex items-center justify-between gap-2 text-left group"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <span className="font-medium text-slate-600">近 {bt.years} 年超跌回溯</span>
                {doneCount > 0 && (
                  <>
                    <span className="text-slate-400">触发 {doneCount} 次</span>
                    <span className="text-slate-400">
                      胜率 <span className="text-slate-700 font-medium">{bt.winRate}%</span>
                    </span>
                    <span className="text-slate-400">
                      平均最大{' '}
                      <span className={`font-semibold ${(bt.avgMax ?? 0) >= 0 ? 'text-red-500' : 'text-emerald-500'}`}>
                        {(bt.avgMax ?? 0) >= 0 ? '+' : ''}{bt.avgMax}%
                      </span>
                    </span>
                  </>
                )}
                {pendCount > 0 && (
                  <span className="text-red-500 font-medium">{pendCount} 笔未满 T+3</span>
                )}
                {!hasBt && (
                  <span className="text-slate-400">近 {bt.years} 年未触发过下轨</span>
                )}
              </div>
              {hasBt && (
                <ChevronDown
                  className={`w-4 h-4 shrink-0 text-slate-400 transition-transform ${btOpen ? 'rotate-180' : ''}`}
                />
              )}
            </button>

            {hasBt && btOpen && (
              <div className="mt-2.5">
                {/* 最大收益落在 +几日的分布 */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-2 text-[11px] text-slate-500">
                  {bt.byDay.map((d) => (
                    <span key={d.day}>
                      +{d.day}日 <span className="text-slate-700 font-medium">{d.count}</span> 次 · 均值{' '}
                      <span className={`font-medium ${d.avg >= 0 ? 'text-red-500' : 'text-emerald-500'}`}>
                        {d.avg >= 0 ? '+' : ''}{d.avg}%
                      </span>
                    </span>
                  ))}
                </div>

                <div className="overflow-hidden rounded-lg border border-slate-100">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        <th className="py-1.5 px-2 text-left font-medium">触发日</th>
                        <th className="py-1.5 px-2 text-right font-medium">买入价</th>
                        <th className="py-1.5 px-2 text-right font-medium">T+1~T+3 最大</th>
                        <th className="py-1.5 px-2 text-right font-medium">出现在</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bt.trades.map((t, ti) => (
                        <tr key={`${t.date}-${ti}`} className="border-t border-slate-50">
                          <td className="py-1.5 px-2">
                            <span className={t.pending ? 'text-red-500 font-semibold' : 'text-slate-600'}>
                              {t.date}
                            </span>
                            {t.pending && (
                              <span className="ml-1.5 text-[10px] text-red-400">
                                {t.elapsed ? `已过 ${t.elapsed} 日` : '待 T+1'}
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-600">{t.buy.toFixed(3)}</td>
                          <td className={`py-1.5 px-2 text-right font-medium ${
                            t.maxRet == null
                              ? 'text-slate-400'
                              : t.maxRet >= 0
                                ? 'text-red-500'
                                : 'text-emerald-500'
                          } ${t.pending ? 'opacity-80' : ''}`}>
                            {t.maxRet == null ? '—' : `${t.maxRet >= 0 ? '+' : ''}${t.maxRet.toFixed(2)}%`}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-500">
                            {t.day == null ? '—' : `+${t.day}日`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                  T 日盘中触及下轨即买入（成交价取下轨与开盘价中较低者），统计 T+1~T+3 盘中最高价的最大浮盈；
                  连续触轨按不同交易日分别计入，用日线高低点近似盘中。
                  日期标红的是还没走满 T+3 的，收益为截至最新的盘中最大浮盈，尚未定型，也不计入上面的胜率和均值。
                </p>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// 均值回归策略卡片
function MeanReversionCard({ etf, rank }: { etf: MeanReversionETF; rank: number }) {
  const signalColors: Record<string, string> = {
    'strongBuy': 'bg-green-600',
    'suggestBuy': 'bg-emerald-500',
    'hold': 'bg-slate-400',
    'suggestSell': 'bg-red-500',
    'strongSell': 'bg-red-700',
  };
  const signalIcons: Record<string, string> = {
    strongBuy: '⬆',
    suggestBuy: '↑',
    hold: '—',
    suggestSell: '↓',
    strongSell: '⬇',
  };

  const ratioBarColor = (ratio: number) => {
    if (ratio < 101) return 'bg-emerald-500';
    if (ratio > 112) return 'bg-red-500';
    return 'bg-blue-500';
  };

  return (
    <Card className="mb-3 bg-white border border-slate-200 shadow-sm hover:shadow-md transition-shadow">
      <CardContent className="p-4">
        {/* 顶部：名称、代码、信号 */}
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <span className="text-lg font-bold text-slate-500">#{rank}</span>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-semibold text-slate-800">{etf.name}</span>
                <span className="text-xs text-slate-400">{etf.code}</span>
              </div>
            </div>
          </div>
          <span className={`px-2 py-0.5 text-xs font-medium ${signalColors[etf.signalLevel] || 'bg-slate-400'} text-white rounded`}>
            {signalIcons[etf.signalLevel] || ''} {etf.signal}
          </span>
        </div>

        {/* 价格 */}
        <div className="flex items-center justify-between mb-3">
          <span className="text-sm text-slate-500">当前价格</span>
          <span className="text-xl font-bold text-slate-800">{(etf.price ?? 0).toFixed(3)}</span>
        </div>

        {/* MA90 倍数 */}
        {etf.ma90 != null && etf.ratioMa90 != null ? (
        <div className="mb-3">
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs text-slate-500">MA90 = {etf.ma90.toFixed(3)}</span>
            <span className={`text-sm font-bold ${etf.ratioMa90 >= 101 ? 'text-red-500' : 'text-emerald-500'}`}>
              {etf.ratioMa90.toFixed(2)}%
            </span>
          </div>
          <div className="w-full bg-slate-100 rounded-full h-2.5">
            <div
              className={`h-2.5 rounded-full ${ratioBarColor(etf.ratioMa90)}`}
              style={{ width: `${Math.min(etf.ratioMa90 / 1.2, 100)}%` }}
            />
          </div>
        </div>
        ) : (
          <div className="mb-3 text-sm text-slate-400">MA90: 数据不足</div>
        )}

        {/* MA250 倍数 */}
        {etf.ma250 != null && etf.ratioMa250 != null ? (
        <div className="mb-3">
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs text-slate-500">MA250 = {etf.ma250.toFixed(3)}</span>
            <span className={`text-sm font-bold ${etf.ratioMa250 >= 101 ? 'text-red-500' : 'text-emerald-500'}`}>
              {etf.ratioMa250.toFixed(2)}%
            </span>
          </div>
          <div className="w-full bg-slate-100 rounded-full h-2.5">
            <div
              className={`h-2.5 rounded-full ${ratioBarColor(etf.ratioMa250)}`}
              style={{ width: `${Math.min(etf.ratioMa250 / 1.2, 100)}%` }}
            />
          </div>
        </div>
        ) : (
          <div className="mb-3 text-sm text-slate-400">MA250: 数据不足</div>
        )}

        {/* 今日涨跌幅 */}
        <div className="flex items-center justify-between pt-2 border-t border-slate-100">
          <span className="text-sm text-slate-500">今日涨跌幅</span>
          <span className={`text-base font-bold ${(etf.todayChange ?? 0) >= 0 ? 'text-red-500' : 'text-emerald-500'}`}>
            {(etf.todayChange ?? 0) >= 0 ? '+' : ''}{etf.todayChange ?? 0}%
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

function SkeletonCard() {
  return (
    <Card className="mb-3 bg-white border border-slate-200 shadow-sm">
      <CardContent className="p-4">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <Skeleton className="h-6 w-8" />
            <div>
              <Skeleton className="h-5 w-32 mb-1" />
              <Skeleton className="h-3 w-16" />
            </div>
          </div>
          <Skeleton className="h-5 w-12 rounded" />
        </div>
        <div className="grid grid-cols-3 gap-2 mb-4">
          <Skeleton className="h-16 rounded-lg" />
          <Skeleton className="h-16 rounded-lg" />
          <Skeleton className="h-16 rounded-lg" />
        </div>
        <Skeleton className="h-5 w-full rounded" />
      </CardContent>
    </Card>
  );
}

// ETF配置内容
function ConfigDialogContent({
  configs,
  onRefresh,
}: {
  configs: EtfConfig[];
  onRefresh: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [showDialog, setShowDialog] = useState(false);
  const [editingConfig, setEditingConfig] = useState<EtfConfig | null>(null);
  const [formData, setFormData] = useState({
    code: '',
    market: 'sz',
    name: '',
    isActive: true,
  });

  const handleAdd = () => {
    setEditingConfig(null);
    setFormData({ code: '', market: 'sz', name: '', isActive: true });
    setShowDialog(true);
  };

  const handleEdit = (config: EtfConfig) => {
    setEditingConfig(config);
    setFormData({
      code: config.code,
      market: config.market,
      name: config.name,
      isActive: config.isActive,
    });
    setShowDialog(true);
  };

  const handleDelete = async (id: number) => {
    if (!confirm('确定要删除这个ETF吗？')) return;
    setLoading(true);
    try {
      await deleteEtfConfig(id);
      onRefresh();
    } catch (err) {
      alert('删除失败');
    } finally {
      setLoading(false);
    }
  };

  const handleToggle = async (id: number, isActive: boolean) => {
    setLoading(true);
    try {
      await updateEtfConfig(id, { isActive });
      onRefresh();
    } catch (err) {
      alert('更新失败');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async () => {
    if (!formData.code || !formData.name) {
      alert('请填写完整信息');
      return;
    }
    setLoading(true);
    try {
      if (editingConfig) {
        await updateEtfConfig(editingConfig.id, formData);
      } else {
        await createEtfConfig(formData);
      }
      setShowDialog(false);
      onRefresh();
    } catch (err) {
      alert(editingConfig ? '修改失败' : '添加失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button size="sm" onClick={handleAdd}>
          <Plus className="h-4 w-4 mr-1" />
          添加ETF
        </Button>
      </div>

      {configs.length === 0 ? (
        <div className="text-center py-8 text-slate-500">暂无ETF配置</div>
      ) : (
        <div className="space-y-3">
          {configs.map((config) => (
            <Card key={config.id}>
              <CardContent className="p-4">
                <div className="flex justify-between items-start">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="font-semibold text-lg">{config.name}</span>
                      <span className="text-xs bg-slate-100 text-slate-600 px-2 py-1 rounded dark:bg-slate-700 dark:text-slate-300">
                        {config.market.toUpperCase()}
                      </span>
                    </div>
                    <p className="text-sm text-slate-500">代码: {config.code}</p>
                  </div>

                  <div className="flex flex-col items-end gap-2">
                    <Switch
                      checked={config.isActive}
                      onCheckedChange={(checked) => handleToggle(config.id, checked)}
                      disabled={loading}
                    />
                    <div className="flex gap-2 mt-2">
                      <Button size="sm" variant="outline" onClick={() => handleEdit(config)}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => handleDelete(config.id)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingConfig ? '修改ETF' : '添加ETF'}</DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <div>
              <label className="text-sm font-medium">ETF代码</label>
              <Input
                className="mt-1"
                placeholder="例如: 159915"
                value={formData.code}
                onChange={(e) => setFormData({ ...formData, code: e.target.value })}
              />
            </div>

            <div>
              <label className="text-sm font-medium">交易市场</label>
              <div className="mt-1 flex gap-2">
                <Button
                  variant={formData.market === 'sz' ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setFormData({ ...formData, market: 'sz' })}
                >
                  深交所 (SZ)
                </Button>
                <Button
                  variant={formData.market === 'sh' ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setFormData({ ...formData, market: 'sh' })}
                >
                  上交所 (SH)
                </Button>
              </div>
            </div>

            <div>
              <label className="text-sm font-medium">ETF名称</label>
              <Input
                className="mt-1"
                placeholder="例如: 创业板ETF"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              />
            </div>

            <div>
              <label className="text-sm font-medium">状态</label>
              <div className="mt-1 flex gap-2">
                <Button
                  variant={formData.isActive ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setFormData({ ...formData, isActive: true })}
                >
                  激活
                </Button>
                <Button
                  variant={!formData.isActive ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setFormData({ ...formData, isActive: false })}
                >
                  停用
                </Button>
              </div>
            </div>

            <div className="flex gap-2 pt-4">
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => setShowDialog(false)}
              >
                取消
              </Button>
              <Button className="flex-1" onClick={handleSubmit} disabled={loading}>
                {editingConfig ? '保存' : '添加'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default function ETFRotationPage() {
  const [rotationData, setRotationData] = useState<RotationResponse | null>(null);
  const [oversoldData, setOversoldData] = useState<OversoldResponse | null>(null);
  const [meanReversionData, setMeanReversionData] = useState<MeanReversionResponse | null>(null);
  const [ma200TrendData, setMa200TrendData] = useState<Ma200TrendResponse | null>(null);
  const [cybDividendData, setCybDividendData] = useState<CybDividendResponse | null>(null);
  const [nationalTeamData, setNationalTeamData] = useState<NationalTeamResponse | null>(null);
  const [aiRotationData, setAiRotationData] = useState<AiRotationResponse | null>(null);
  const [aiVersionKey, setAiVersionKey] = useState<AiRotationVersionKey>('conservative');
  const [configs, setConfigs] = useState<EtfConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdate, setLastUpdate] = useState<string>('');
  const [currentStrategy, setCurrentStrategy] = useState<StrategyType>('rotation');

  // 请求序号 + 当前策略的 ref，用于在 fetchData 里判断响应是否过期
  const reqSeqRef = useRef(0);
  const strategyRef = useRef<StrategyType>(currentStrategy);
  // 已就绪数据所属的策略：只有当它等于当前策略时，才允许渲染这份数据。
  // 仅靠 loading 无法避免残留 —— 切回旧策略时旧数据仍在 state 里，会瞬间命中并跳过骨架屏。
  const [readyStrategy, setReadyStrategy] = useState<StrategyType | null>(null);

  // 切换策略：立即让在途请求失效，并同步 ref，避免旧策略响应回填到页面
  const handleStrategyChange = (next: StrategyType) => {
    if (next === currentStrategy) return;
    reqSeqRef.current += 1;      // 让所有在途请求失效
    strategyRef.current = next;  // 同步更新，fetchData 里据此判断
    setReadyStrategy(null);      // 关键：立刻作废"已就绪"标记，强制走骨架屏
    setCurrentStrategy(next);
    setError(null);
    setLoading(true);            // 立即进入骨架屏，不等 useEffect
  };

  const fetchData = async () => {
    // 请求序号：快速切换 tab 时，先发出的请求可能后返回，必须丢弃过期响应
    const reqId = ++reqSeqRef.current;
    const strategyAtRequest = currentStrategy;
    strategyRef.current = strategyAtRequest;
    const isStale = () => reqId !== reqSeqRef.current || strategyAtRequest !== strategyRef.current;

    setLoading(true);
    setError(null);

    try {
      if (strategyAtRequest === 'rotation') {
        const rotation = await getETFStrategy();
        if (!isStale()) setRotationData(rotation as RotationResponse);
      } else if (strategyAtRequest === 'oversold') {
        const oversold = await getOversoldStrategy();
        if (!isStale()) setOversoldData(oversold as OversoldResponse);
      } else if (strategyAtRequest === 'meanReversion') {
        const mr = await getMeanReversionStrategy();
        if (!isStale()) setMeanReversionData(mr as MeanReversionResponse);
      } else if (strategyAtRequest === 'ma200Trend') {
        const trend = await getMa200TrendStrategy();
        if (!isStale()) setMa200TrendData(trend as Ma200TrendResponse);
      } else if (strategyAtRequest === 'nationalTeam') {
        const nt = await getNationalTeam();
        if (!isStale()) setNationalTeamData(nt as NationalTeamResponse);
      } else if (strategyAtRequest === 'aiRotation') {
        const aiRot = await getAiRotationStrategy();
        if (!isStale()) setAiRotationData(aiRot as AiRotationResponse);
      } else {
        const cyb = await getCybDividendStrategy();
        if (!isStale()) setCybDividendData(cyb as CybDividendResponse);
      }
      if (!isStale()) setLastUpdate(new Date().toLocaleTimeString('zh-CN'));
      if (!isStale()) setReadyStrategy(strategyAtRequest);  // 数据与策略绑定，成功后标记就绪
    } catch (err: any) {
      if (isStale()) return;
      console.error('获取数据失败:', err);
      setError(err.message || '获取数据失败');
    } finally {
      if (!isStale()) setLoading(false);
    }
  };

  const loadConfigs = async () => {
    try {
      const data = await getEtfConfigs();
      setConfigs(data);
    } catch (err) {
      console.error('获取配置失败:', err);
    }
  };

  useEffect(() => {
    fetchData();
    loadConfigs();
  }, [currentStrategy]);

  // 份额补齐是后台异步跑完才落盘的：当晚沪市先到、深市晚几个小时，页面会先
  // 拿到「12-04 待深市披露」的状态。补完静默刷新一次，省得让人自己按 F5。
  // 只跟着 backfill.running 走，跑完（running=false）自然停，最多 4 次。
  const ntFlowRunning = nationalTeamData?.data?.flow?.backfill?.running ?? false;
  const ntRetryRef = useRef(0);
  useEffect(() => {
    if (currentStrategy !== 'nationalTeam' || !ntFlowRunning) return;
    if (ntRetryRef.current >= 4) return;
    ntRetryRef.current += 1;
    const timer = setTimeout(async () => {
      try {
        const nt = await getNationalTeam();
        setNationalTeamData(nt as NationalTeamResponse);
      } catch {
        /* 静默失败，下一次进页面再说 */
      }
    }, 8000);
    return () => clearTimeout(timer);
  }, [currentStrategy, ntFlowRunning]);
  // 切到别的策略再回来时重新计数
  useEffect(() => {
    if (currentStrategy !== 'nationalTeam') ntRetryRef.current = 0;
  }, [currentStrategy]);

  const isOversoldMode = currentStrategy === 'oversold';
  const isMeanReversionMode = currentStrategy === 'meanReversion';
  const isMa200TrendMode = currentStrategy === 'ma200Trend';
  const isCybDividendMode = currentStrategy === 'cybDividend';
  const isNationalTeamMode = currentStrategy === 'nationalTeam';
  const isAiRotationMode = currentStrategy === 'aiRotation';

  // 数据就绪性：readyStrategy 必须与当前策略一致，否则视为未就绪。
  // 这样切回任何策略都不会复用到上一轮的旧对象（残留的根因）。
  const isReady = readyStrategy === currentStrategy;

  // 按策略绑定的数据视图：未就绪时一律为 null，渲染层拿不到旧数据。
  const rotationView = isReady && !isMa200TrendMode && !isMeanReversionMode && !isOversoldMode && !isCybDividendMode && !isNationalTeamMode && !isAiRotationMode ? rotationData : null;
  const oversoldView = isReady && isOversoldMode ? oversoldData : null;
  const meanReversionView = isReady && isMeanReversionMode ? meanReversionData : null;
  const ma200TrendView = isReady && isMa200TrendMode ? ma200TrendData : null;
  const cybDividendView = isReady && isCybDividendMode ? cybDividendData : null;
  const nationalTeamView = isReady && isNationalTeamMode ? nationalTeamData : null;
  const aiRotationView = isReady && isAiRotationMode ? aiRotationData : null;

  const currentData = aiRotationView || nationalTeamView || cybDividendView || ma200TrendView || meanReversionView || oversoldView || rotationView;

  // 当前策略数据尚未就绪时，一律显示骨架屏（即使 loading 已为 false）
  const showSkeleton = loading || !isReady || !currentData;

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Header */}
      <header className="sticky top-0 z-10 bg-white border-b border-slate-200">
        <div className="container mx-auto px-4 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-[#eef2ff] flex items-center justify-center shrink-0">
                <Layers className="w-[22px] h-[22px] text-[#4f46e5]" strokeWidth={2.2} />
              </div>
              <div>
                <h1 className="text-xl font-bold text-[#4338ca] leading-tight">策略金库</h1>
                <p className="text-xs text-slate-400">
                  {isAiRotationMode ? 'AI轮动' : isNationalTeamMode ? '国家队监控' : isCybDividendMode ? '市场情绪' : isMa200TrendMode ? '美股MA200趋势' : isMeanReversionMode ? '均值回归' : isOversoldMode ? '超跌策略' : '趋势轮动'}
                </p>
              </div>
            </div>
            
            <div className="flex items-center gap-2">
              <Select value={currentStrategy} onValueChange={(v) => handleStrategyChange(v as StrategyType)}>
                <SelectTrigger className="w-[120px] h-9 bg-slate-100 border-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="rotation">趋势轮动</SelectItem>
                  <SelectItem value="aiRotation">AI轮动</SelectItem>
                  <SelectItem value="oversold">超跌策略</SelectItem>
                  <SelectItem value="cybDividend">市场情绪</SelectItem>
                  <SelectItem value="nationalTeam">国家队监控</SelectItem>
                  <SelectItem value="ma200Trend">美股MA200</SelectItem>
                  <SelectItem value="meanReversion">均值回归</SelectItem>
                </SelectContent>
              </Select>

              <button
                onClick={fetchData}
                disabled={loading}
                className="p-2 rounded-lg hover:bg-slate-100 transition-colors"
                title="刷新数据"
              >
                <RefreshCw className={`h-5 w-5 text-slate-500 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-4 py-6">
        {/* Content */}
        {showSkeleton ? (
          <div>
            {[1, 2, 3, 4].map((i) => <SkeletonCard key={i} />)}
          </div>
        ) : error ? (
          <Card className="p-8 text-center border-slate-200">
            <p className="text-red-500 mb-4 font-medium">{error}</p>
            <Button onClick={fetchData} variant="outline">
              重新加载
            </Button>
          </Card>
        ) : (
          <>
            {/* 汇总信息 */}
            <Card className="mb-4 bg-white border border-slate-200 shadow-sm">
              <CardContent className="p-4">
                <div className="flex items-center justify-between mb-3">
                  {isAiRotationMode ? (() => {
                    const ar = aiRotationView?.data;
                    const activeVer = ar?.versions.find((v) => v.key === aiVersionKey) || ar?.versions[0];
                    const actColor =
                      activeVer?.action.type === 'defend'
                        ? 'text-emerald-600'
                        : activeVer?.action.type === 'rebalance'
                        ? 'text-amber-600'
                        : 'text-blue-600';
                    const recText =
                      activeVer?.recommendedHoldings
                        .map((h) => `${h.name}${h.weight < 99.5 ? ` ${h.weight.toFixed(0)}%` : ''}`)
                        .join(' + ') || '空仓';
                    return (
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <Shield className="w-4 h-4 sm:w-5 sm:h-5 text-indigo-600 shrink-0" />
                        <span className="text-sm font-medium text-slate-700">
                          {activeVer?.name || 'AI轮动'}
                        </span>
                        <span className={`text-sm font-bold ${actColor}`}>
                          {activeVer?.action.label || '-'}
                        </span>
                        <span className="text-xs text-slate-500 truncate">
                          → {recText}
                        </span>
                      </div>
                    );
                  })() : isMa200TrendMode ? (
                    <div className="flex items-center gap-2">
                      <Shield className="w-5 h-5 text-emerald-500" />
                      <span className="text-sm font-medium text-slate-700">
                        当前仓位
                      </span>
                      <span className={`text-sm font-bold ${ma200TrendView?.data.state.current === 1 ? 'text-red-600' : ma200TrendView?.data.state.current === 2 ? 'text-blue-600' : 'text-slate-500'}`}>
                        {ma200TrendView?.data.state.currentName || '-'}
                      </span>
                      {ma200TrendView?.data.state.changed && (
                        <span className="text-xs px-1.5 py-0.5 bg-amber-100 text-amber-700 rounded">
                          今日有变化
                        </span>
                      )}
                    </div>
                  ) : isMeanReversionMode ? (
                    <div className="flex items-center gap-2">
                      <Shield className="w-5 h-5 text-emerald-500" />
                      <span className="text-sm font-medium text-slate-700 mr-2">
                        信号分布
                      </span>
                      {(() => {
                        const etfs = meanReversionView?.data.etfs || [];
                        const counts = { '强烈买入': 0, '建议买入': 0, '观察/持有': 0, '建议卖出': 0, '强烈卖出': 0 };
                        etfs.forEach(e => { if (e.signal in counts) (counts as Record<string, number>)[e.signal]++; });
                        return (
                          <div className="flex gap-2 text-xs">
                            {Object.entries(counts).map(([k, v]) => {
                              const colors: Record<string, string> = { '强烈买入': 'text-red-600', '建议买入': 'text-orange-500', '观察/持有': 'text-slate-500', '建议卖出': 'text-yellow-600', '强烈卖出': 'text-green-600' };
                              return <span key={k} className={`${colors[k] || 'text-slate-500'} font-medium`}>{k} {v}</span>;
                            })}
                          </div>
                        );
                      })()}
                    </div>
                  ) : isNationalTeamMode ? (() => {
                    const nt = nationalTeamView?.data;
                    // 全部标的的报价都过期时，「0 显著 / 0 放量」是假象——那是没数据，
                    // 不是没放量。这里必须换成明确的数据源告警。
                    const staleAll = !!nt && nt.summary.totalCount > 0
                      && (nt.quoteStaleCount ?? 0) >= nt.summary.totalCount;
                    return (
                      <div className="flex items-center gap-2">
                        <Shield className={`w-5 h-5 ${staleAll ? 'text-red-500' : 'text-emerald-500'}`} />
                        <span className="text-sm font-medium text-slate-700">
                          {staleAll ? '行情未更新' : '放量异动'}
                        </span>
                        <span className={`text-sm font-bold ${
                          staleAll
                            ? 'text-red-600'
                            : (nt?.summary.strongCount ?? 0) > 0
                            ? 'text-red-600'
                            : (nt?.summary.alertCount ?? 0) > 0
                            ? 'text-orange-600'
                            : 'text-slate-600'
                        }`}>
                          {!nt
                            ? '-'
                            : staleAll
                            ? `${nt.quoteStaleCount}/${nt.summary.totalCount} 只无有效报价`
                            : `${nt.summary.strongCount} 显著 / ${nt.summary.alertCount} 放量`}
                        </span>
                        <span className="text-xs text-slate-500">
                          {nt?.marketStatus || ''}
                          {nt?.quoteDate && nt.quoteDate !== nt.timestamp.slice(0, 10)
                            ? ` · 行情 ${nt.quoteDate.slice(5)} 收盘`
                            : ''}
                        </span>
                      </div>
                    );
                  })() : isCybDividendMode ? (
                    <div className="flex items-center gap-2">
                      <Shield className="w-5 h-5 text-emerald-500" />
                      <span className="text-sm font-medium text-slate-700">
                        当前状态
                      </span>
                      <span className={`text-sm font-bold ${
                        cybDividendView?.data.state === '逃顶' || cybDividendView?.data.state === '警戒'
                          ? 'text-orange-600'
                          : cybDividendView?.data.state === '抄底' || cybDividendView?.data.state === '机会'
                          ? 'text-blue-600'
                          : 'text-slate-600'
                      }`}>
                        {cybDividendView?.data.state || '-'}
                      </span>
                      <span className="text-xs text-slate-500">
                        比值 {cybDividendView?.data.ratio?.toFixed(4) ?? '-'}
                      </span>
                      <span className={`text-xs font-medium ${
                        (cybDividendView?.data.growth.changePct ?? 0) >= 0 ? 'text-red-500' : 'text-emerald-500'
                      }`}>
                        创业板 {cybDividendView?.data.growth.changePct != null
                          ? `${cybDividendView.data.growth.changePct >= 0 ? '+' : ''}${cybDividendView.data.growth.changePct.toFixed(2)}%`
                          : '-'}
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Shield className="w-5 h-5 text-emerald-500" />
                      <span className="text-sm font-medium text-slate-700">
                        建议持仓
                      </span>
                      <span className="text-sm font-bold text-emerald-600">
                        {(() => {
                          // 趋势轮动：后端已按「候选池优先 + 收益得分降序」排好，
                          // recommend 只会是候选池 7 只里分数最高、状态正常的那只。
                          if (!isOversoldMode && rotationView?.data.etfs) {
                            const code = rotationView.data.recommend;
                            const pick = code
                              ? rotationView.data.etfs.find((etf) => etf.code === code)
                              : null;
                            return pick ? pick.name : '空仓';
                          }
                          // 超跌策略：使用第一个推荐
                          return isOversoldMode 
                            ? (oversoldView?.data.recommend?.[0] || '空仓')
                            : '空仓';
                        })()}
                      </span>
                      {!isOversoldMode && (
                        <span
                          className="text-[11px] text-slate-400"
                          title="只在 城投债 / 纳指 / 黄金 / 创业板 / 科创50 / 科创100 / 科创200 中选，其余标的只作分数参考"
                        >
                          7 只候选池
                        </span>
                      )}
                    </div>
                  )}
                  <span className="text-xs text-slate-400">
                    {isNationalTeamMode ? '生成于' : '更新时间:'} {lastUpdate}
                  </span>
                </div>
                {/* 规则说明 */}
                {isAiRotationMode ? (() => {
                  const ar = aiRotationView?.data;
                  const activeVer = ar?.versions.find((v) => v.key === aiVersionKey) || ar?.versions[0];
                  const btnTheme: Record<AiRotationVersionKey, { active: string; dot: string }> = {
                    conservative: { active: 'bg-blue-600 text-white shadow-xs', dot: 'bg-blue-500' },
                    balanced: { active: 'bg-violet-600 text-white shadow-xs', dot: 'bg-violet-500' },
                    aggressive: { active: 'bg-red-600 text-white shadow-xs', dot: 'bg-red-500' },
                  };
                  return (
                    <div className="space-y-2.5">
                      {/* 顶部三版本切换器（移动端单行 3 格，切换后上下全联动） */}
                      <div className="grid grid-cols-3 gap-1.5 bg-slate-100 p-1 rounded-lg">
                        {(ar?.versions || []).map((v) => {
                          const isAct = v.key === (activeVer?.key || 'conservative');
                          const bt = btnTheme[v.key];
                          return (
                            <button
                              key={v.key}
                              type="button"
                              onClick={() => setAiVersionKey(v.key)}
                              className={`relative rounded-md py-1.5 px-1.5 sm:px-2.5 text-center transition-all cursor-pointer ${
                                isAct
                                  ? bt.active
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

                      {/* 当前版本精简规则与参数胶囊（随切换联动） */}
                      {activeVer && (
                        <div className="bg-slate-50 rounded-lg p-2.5 text-xs text-slate-600 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-medium text-slate-700">
                              {activeVer.params.enableBoardProxy ? '全市场行业40日选强' : '纯6只核心宽基'}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-mono text-slate-700">
                              R²≥{activeVer.params.r2Floor.toFixed(2)}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[11px] text-slate-700">
                              {activeVer.params.volTarget ? `控波${(activeVer.params.volTarget * 100).toFixed(0)}%` : '不控波满仓'}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[11px] text-slate-700">
                              {activeVer.params.enableDualGrowthSplit ? '双创各半仓' : '集中Top1'}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[11px] font-medium">
                              14:20执行
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 leading-relaxed">
                            {activeVer.tagline}
                            {ar?.meta ? ` · ${ar.meta.marketStatus} (${ar.meta.quoteDate.slice(5)} ${ar.meta.quoteTime.slice(0, 5)})` : ''}
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })() : isMa200TrendMode ? (
                  <div className="bg-slate-50 rounded-lg p-3 text-xs text-slate-600 space-y-1">
                    <p className="font-medium text-slate-700 mb-1">操作规则：只看一个数 ratio = QQQ 价格 / QQQ 的 MA200</p>
                    <div className="grid grid-cols-3 gap-1.5">
                      <div className="bg-slate-100 rounded p-2">
                        <p className="font-medium text-slate-600 text-xs">下轨 1.01</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">跌破 → 清仓<br/>站上 → 买入 TQQQ</p>
                      </div>
                      <div className="bg-red-50 rounded p-2">
                        <p className="font-medium text-red-600 text-xs">上轨 1.14</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">涨破 → TQQQ 换成 QQQ<br/>降杠杆防守</p>
                      </div>
                      <div className="bg-blue-50 rounded p-2">
                        <p className="font-medium text-blue-600 text-xs">回落 1.06</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">QQQ 跌回 1.06 以下<br/>换回 TQQQ</p>
                      </div>
                    </div>
                    <p className="text-slate-500 text-[11px] pt-1.5 leading-relaxed">
                      <span className="font-medium text-slate-600">注意 1.06~1.14 是「滞回带」：区间内不产生任何交易，持什么就继续持什么。</span>
                      <br />
                      同样一个 ratio 落在区间里，空仓者会买 TQQQ，持 QQQ 者却仍持 QQQ —— 结果只取决于你上一交易日拿着什么。
                    </p>
                  </div>
                ) : isNationalTeamMode ? (
                  <div className="bg-slate-50 rounded-lg p-3 text-xs text-slate-600 space-y-1">
                    <p className="font-medium text-slate-700 mb-1">预警规则：量比 = 今日累计成交额 ÷ 近5日同一时刻平均成交额</p>
                    <div className="grid grid-cols-3 gap-2">
                      <div className="bg-red-50 rounded p-2">
                        <p className="font-medium text-red-600 text-xs">≥ 2.0x 显著放量</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">多只同时出现<br/>更值得关注</p>
                      </div>
                      <div className="bg-orange-50 rounded p-2">
                        <p className="font-medium text-orange-600 text-xs">1.5x ~ 2.0x 放量</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">观察是否持续<br/>是否伴随急跌</p>
                      </div>
                      <div className="bg-emerald-50 rounded p-2">
                        <p className="font-medium text-emerald-600 text-xs">&lt; 1.5x 正常</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">无信号<br/>不构成任何操作建议</p>
                      </div>
                    </div>
                    <p className="text-slate-500 text-[11px] pt-1.5 leading-relaxed">
                      <span className="font-medium text-slate-600">本卡片只是预警器：</span>
                      用成交额而非成交量（避免跨品种价格与份额拆分失真）。放量 ≠ 国家队入场，也可能是套利/做市/调仓。请结合盘中走势与消息面自行二次判断。
                    </p>
                  </div>
                ) : isCybDividendMode ? (
                  <div className="bg-slate-50 rounded-lg p-3 text-xs text-slate-600 space-y-1">
                    <p className="font-medium text-slate-700 mb-1">操作规则：只看一个数 比值 = 创业板指(399006) / 中证红利(000922)</p>
                    <div className="grid grid-cols-6 gap-1.5">
                      <div className="bg-blue-50 rounded p-2">
                        <p className="font-medium text-blue-700 text-xs">&lt; 0.30</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">抄底<br/>重仓创业板</p>
                      </div>
                      <div className="bg-sky-50 rounded p-2">
                        <p className="font-medium text-sky-600 text-xs">0.30~0.35</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">机会<br/>分批买入</p>
                      </div>
                      <div className="bg-cyan-50 rounded p-2">
                        <p className="font-medium text-cyan-600 text-xs">0.35~0.40</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">观察<br/>等待信号</p>
                      </div>
                      <div className="bg-slate-100 rounded p-2">
                        <p className="font-medium text-slate-600 text-xs">0.40~0.65</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">中性<br/>不操作</p>
                      </div>
                      <div className="bg-orange-50 rounded p-2">
                        <p className="font-medium text-orange-600 text-xs">0.65~0.70</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">警戒<br/>减仓成长</p>
                      </div>
                      <div className="bg-red-50 rounded p-2">
                        <p className="font-medium text-red-600 text-xs">&gt; 0.70</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">逃顶<br/>清仓成长</p>
                      </div>
                    </div>
                    <p className="text-slate-500 text-[11px] pt-1.5 leading-relaxed">
                      <span className="font-medium text-slate-600">比值是市场风险偏好的温度计：</span>
                      创业板代表高估值成长，中证红利代表低估值高股息。比值越低说明成长被杀得越狠（潜在底部），越高说明成长越泡沫化（潜在顶部）。
                    </p>
                  </div>
                ) : isMeanReversionMode ? (
                  <div className="bg-slate-50 rounded-lg p-3 text-xs text-slate-600 space-y-1">
                    <p className="font-medium text-slate-700 mb-1">操作规则：</p>
                    <div className="grid grid-cols-5 gap-1.5">
                      <div className="bg-red-50 rounded p-2">
                        <p className="font-medium text-red-600 text-xs">强烈买入</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">MA90和MA250<br/>均低于1.01倍</p>
                      </div>
                      <div className="bg-orange-50 rounded p-2">
                        <p className="font-medium text-orange-500 text-xs">建议买入</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">MA90或MA250<br/>低于1.01倍</p>
                      </div>
                      <div className="bg-slate-50 rounded p-2">
                        <p className="font-medium text-slate-500 text-xs">观察/持有</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">介于1.01倍<br/>至1.12倍之间</p>
                      </div>
                      <div className="bg-yellow-50 rounded p-2">
                        <p className="font-medium text-yellow-600 text-xs">建议卖出</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">MA90或MA250<br/>高于1.12倍</p>
                      </div>
                      <div className="bg-green-50 rounded p-2">
                        <p className="font-medium text-green-600 text-xs">强烈卖出</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">MA90和MA250<br/>均高于1.12倍</p>
                      </div>
                    </div>
                  </div>
                ) : isOversoldMode ? (
                  <div className="bg-slate-50 rounded-lg p-3 text-xs text-slate-600 space-y-1">
                    <p className="font-medium text-slate-700 mb-1">
                      操作规则：ENE 下轨 = MA10 × 0.91，跌破即建仓，越跌越加，分批止盈
                    </p>
                    <div className="grid grid-cols-3 gap-2">
                      <div className="bg-blue-50 rounded p-2">
                        <p className="font-medium text-blue-700 text-xs">建仓 1/4</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">
                          T 日盘中第一次跌破下轨，买 1/4<br />
                          不便盯盘 → 收盘前买<br />
                          或第二天开盘买，同为 1/4
                        </p>
                      </div>
                      <div className="bg-amber-50 rounded p-2">
                        <p className="font-medium text-amber-600 text-xs">加仓 1/4 → 1/2</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">
                          T+1 日起，每再跌 1ATR 加一档<br />
                          先加 1/4，再加 1/2<br />
                          三档合计满仓 · 1ATR 见卡片 ATR(20)
                        </p>
                      </div>
                      <div className="bg-emerald-50 rounded p-2">
                        <p className="font-medium text-emerald-600 text-xs">止盈 1~2ATR</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">
                          均价 +1ATR 先卖一半<br />
                          +2ATR 清掉剩下的<br />
                          最后一次加仓后第 3 个交易日收盘 → 了结
                        </p>
                      </div>
                    </div>
                    <p className="text-slate-500 text-[11px] pt-1.5 leading-relaxed">
                      <span className="font-medium text-slate-600">加仓档位从首次建仓价往下数，止盈从加仓后的持仓均价往上数</span>
                      —— 所以跌下去加过仓的，均价被拉低，1ATR 的止盈反而更容易够到。
                      1ATR 取 20 日平均真实波幅（卡片上的 ATR(20)）。分批卖出的比例（几成在 1ATR、几成留到 2ATR）可自行调整；
                      <span className="font-medium text-slate-600">持有期从最后一次加仓日起算</span>，第 3 个交易日收盘无论盈亏都了结，没加过仓就是从建仓日算。
                      不设硬止损，靠「首笔只投 1/4」的仓位结构控风险，跌破下轨后继续阴跌属于这套规则预期内的情形。
                    </p>
                  </div>
                ) : (
                  <div className="bg-slate-50 rounded-lg p-3 text-xs text-slate-600 space-y-1">
                    <p className="font-medium text-slate-700 mb-1">操作规则：</p>
                    <div className="grid grid-cols-4 gap-2">
                      <div className="bg-red-50 rounded p-2">
                        <p className="font-medium text-red-600 text-xs">清仓</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">
  跌幅拦截状态
</p>
                      </div>
                      <div className="bg-amber-50 rounded p-2">
                        <p className="font-medium text-amber-600 text-xs">警戒</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">
  跌破20日线<br/>ENE上轨<br/>ATR止盈<br/>收益得分超过3
</p>
                      </div>
                      <div className="bg-emerald-50 rounded p-2">
                        <p className="font-medium text-emerald-600 text-xs">加仓</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">
  ENE下限
</p>
                      </div>
                      <div className="bg-blue-50 rounded p-2">
                        <p className="font-medium text-blue-600 text-xs">分数上限</p>
                        <p className="text-slate-500 text-[11px] leading-relaxed">
  常规选择5<br/>保守选择3
</p>
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-500 pt-1.5 leading-relaxed">
                      <span className="font-medium text-slate-600">建议持仓：</span>
                      只在候选池（城投债 / 纳指 / 黄金 / 创业板 / 科创50 / 科创100 / 科创200）内、
                      且<span className="font-semibold text-blue-600">
                        收益得分 ≥ {rotationView?.data.summary?.minAnnReturn ?? -0.1}
                      </span>
                      、状态正常的标的里取收益得分最高的一只；池外标的只做分数参考，都不满足则空仓。
                      <span className="text-slate-400">
                        {' '}当前池内达标 {rotationView?.data.summary?.recommended ?? 0} 只。
                      </span>
                    </p>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* ETF 列表 */}
            <div>
              <h2 className="text-sm font-medium text-slate-500 mb-2.5">
                {isAiRotationMode
                  ? `${(aiRotationView?.data.versions.find((v) => v.key === aiVersionKey) || aiRotationView?.data.versions[0])?.name || 'AI轮动'} · 实时持仓与回测`
                  : isMa200TrendMode
                  ? '美股 QQQ / TQQQ'
                  : isNationalTeamMode
                  ? '宽基 ETF 放量监控'
                  : isCybDividendMode
                  ? '创业板指 / 中证红利'
                  : isMeanReversionMode
                  ? `均值回归 (${meanReversionView?.data?.etfs?.length ?? 0})`
                  : isOversoldMode
                  ? `ENE下轨标的 · 宽基 ${oversoldView?.data?.summary?.broadTotal ?? 0} / 行业 ${oversoldView?.data?.summary?.sectorTotal ?? 0}`
                  : `趋势排名 (${rotationView?.data?.etfs?.length ?? 0})`}
              </h2>
              
              {isAiRotationMode ? (
                aiRotationView?.data ? (
                  <AiRotationCard
                    data={aiRotationView.data}
                    selectedKey={aiVersionKey}
                  />
                ) : (
                  <Card className="p-8 text-center border-slate-200">
                    <p className="text-slate-500">暂无数据</p>
                  </Card>
                )
              ) : isMa200TrendMode ? (
                ma200TrendView?.data ? (
                  <Ma200TrendCard data={ma200TrendView.data} />
                ) : (
                  <Card className="p-8 text-center border-slate-200">
                    <p className="text-slate-500">暂无数据</p>
                  </Card>
                )
              ) : isNationalTeamMode ? (
                nationalTeamView?.data ? (
                  <NationalTeamCard data={nationalTeamView.data} />
                ) : (
                  <Card className="p-8 text-center border-slate-200">
                    <p className="text-slate-500">暂无数据</p>
                  </Card>
                )
              ) : isCybDividendMode ? (
                cybDividendView?.data ? (
                  <CybDividendCard data={cybDividendView.data} />
                ) : (
                  <Card className="p-8 text-center border-slate-200">
                    <p className="text-slate-500">暂无数据</p>
                  </Card>
                )
              ) : isMeanReversionMode ? (
                (() => {
                  const sorted = [...(meanReversionView?.data.etfs || [])].sort((a, b) => {
                    const order: Record<string, number> = { strongBuy: 0, suggestBuy: 1, hold: 2, suggestSell: 3, strongSell: 4 };
                    return (order[a.signalLevel] ?? 99) - (order[b.signalLevel] ?? 99);
                  });
                  return sorted.map((etf, index) => (
                    <MeanReversionCard key={etf.code} etf={etf} rank={index + 1} />
                  ));
                })()
              ) : isOversoldMode ? (
                (() => {
                  const broad = oversoldView?.data.broad || [];
                  const sector = oversoldView?.data.sector || [];
                  const groups = [
                    { key: 'broad', title: '宽基 / 商品 / 债', hint: '整体市场敞口', list: broad, accent: 'bg-blue-500' },
                    { key: 'sector', title: '行业 / 概念', hint: '单一赛道，波动更大', list: sector, accent: 'bg-violet-500' },
                  ];
                  return groups.map((g) => (
                    <div key={g.key} className="mb-6">
                      <div className="flex items-center gap-2 mb-2.5">
                        <span className={`w-1 h-4 rounded ${g.accent}`} />
                        <span className="text-sm font-semibold text-slate-700">{g.title}</span>
                        <span className="text-xs text-slate-400">{g.hint}</span>
                        <span className="text-xs text-slate-400">· 前 {g.list.length} 名</span>
                      </div>
                      {g.list.length ? (
                        g.list.map((etf, index) => (
                          <OversoldCard key={`${g.key}-${etf.code}`} etf={etf} rank={index + 1} />
                        ))
                      ) : (
                        <Card className="p-6 text-center border-slate-200">
                          <p className="text-sm text-slate-400">暂无数据</p>
                        </Card>
                      )}
                    </div>
                  ));
                })()
              ) : (
                // 后端已按「候选池优先 + 收益得分降序」排好，这里不再重排，
                // 保证 #1 就是顶部的「建议持仓」，池外标的沉到最后并标「仅参考」。
                (rotationView?.data.etfs || []).map((etf, index) => (
                  <RotationCard key={etf.code} etf={etf} rank={index + 1} />
                ))
              )}
            </div>
          </>
        )}

        {/* Footer */}
        <div className="mt-8 text-center text-xs text-slate-400">
          <p>数据仅供参考，不构成投资建议</p>
          <p className="mt-1">市场有风险，投资需谨慎</p>
        </div>
      </main>

    </div>
  );
}
