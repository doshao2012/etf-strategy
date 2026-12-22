// ETF Rotation API Client
// Uses environment variable for API base URL

// API 基础 URL - 从环境变量读取，或使用相对路径
const API_BASE_URL = (process.env.NEXT_PUBLIC_API_BASE_URL || '').replace(/\/+$/, '');

export interface ETFMetrics {
  code: string;
  name: string;
  /** 是否在「建议持仓」候选池内，池外标的只作分数参考 */
  recommendable?: boolean;
  score: number;
  estimatedScore?: number;
  rSquared: number;
  price: number;
  todayChange: number;
  status: string;
  slope?: number;
  annualReturn?: number;
}

export interface StrategyResponse {
  code: number;
  data: {
    etfs: ETFMetrics[];
    // 后端只在候选池内选一只，可能为空（空仓），不是数组
    recommend: string | null;
    recommendCode: string | null;
    timestamp: string;
    dataSource: string;
    summary: {
      total: number;
      /** 池内 + 收益得分达标 + 状态正常的数量（能进建议持仓的） */
      recommended?: number;
      /** 收益得分达标的数量（含池外，仅参考） */
      qualified?: number;
      /** 建议持仓的收益得分下限，默认 -0.1 */
      minAnnReturn?: number;
      topPick: string;
      oversoldSignals?: number;
    };
  };
  message: string;
}

// 超跌策略ETF数据
/** 一次历史超跌触发的回溯记录：T 日碰轨买入 → T+1~T+3 内盘中最大收益 */
export interface OversoldTrade {
  /** 触发日（碰下轨当天） */
  date: string;
  /** 买入价：min(当日开盘价, 下轨) */
  buy: number;
  /** T+1~T+3 盘中最大收益（%）；当天刚触发还没 T+1 时为 null */
  maxRet: number | null;
  /** 最大收益出现在 +几日；无后续数据时为 null */
  day: number | null;
  /** 取得最大收益的日期 */
  maxDate: string | null;
  /** 还没走满 T+3，收益只是截至当前的盘中最大浮盈 */
  pending?: boolean;
  /** 触发后已走完的交易日数，0 = 当天刚触发 */
  elapsed?: number | null;
}

export interface OversoldBacktest {
  years: number;
  /** 已走满 T+3 的触发次数（连续触轨按不同交易日分别计入） */
  count: number;
  /** 还没走满 T+3 的观察中记录数 */
  pendingCount?: number;
  winRate: number | null;
  avgMax: number | null;
  medianMax: number | null;
  bestMax: number | null;
  worstMax: number | null;
  /** 最大收益落在 +1/+2/+3 的分布 */
  byDay: { day: number; count: number; avg: number }[];
  /** 全部触发明细，按日期倒序 */
  trades: OversoldTrade[];
}

export interface OversoldETF {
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

export interface OversoldResponse {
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

async function fetchAPI<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const url = API_BASE_URL ? `${API_BASE_URL}${endpoint}` : endpoint;
  const t0 = Date.now();
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
    next: { revalidate: 60 },
  });
  const tHead = Date.now();
  const body = await res.json();
  const t1 = Date.now();

  // 浏览器控制台可见：一眼分清"前端请求慢"还是"后端算得慢"。
  // X-Server-Cost 由后端在每个策略接口上回传（服务端计算耗时）。
  const serverCost = res.headers.get('X-Server-Cost');
  console.log(
    `[API] ${endpoint} 总耗时 ${t1 - t0}ms (首字节 ${tHead - t0}ms, 读body ${t1 - tHead}ms)` +
    (serverCost ? ` | 后端计算 ${Number(serverCost) * 1000}ms` : ' | 后端未返回耗时头')
  );

  if (!res.ok) {
    throw new Error(`API Error: ${res.status} ${res.statusText}`);
  }

  return body as T;
}

export function getETFStrategy(): Promise<StrategyResponse> {
  return fetchAPI<StrategyResponse>('/api/strategy/etf-rotation');
}

export function getOversoldStrategy(): Promise<OversoldResponse> {
  return fetchAPI<OversoldResponse>('/api/strategy/oversold');
}

// 均值回归策略
export interface MeanReversionETF {
  code: string;
  name: string;
  price: number;
  todayChange: number;
  ma90: number;
  ma250: number;
  ratioMa90: number;
  ratioMa250: number;
  signal: string;
  signalLevel: string;
  dataCount: number;
}

export interface MeanReversionResponse {
  code: number;
  data: {
    etfs: MeanReversionETF[];
    timestamp: string;
    summary: {
      total: number;
      strongBuy: number;
      suggestBuy: number;
      hold: number;
      suggestSell: number;
      strongSell: number;
    };
  };
  message: string;
}

export function getMeanReversionStrategy(): Promise<MeanReversionResponse> {
  return fetchAPI<MeanReversionResponse>('/api/strategy/mean-reversion');
}

// 美股 QQQ/TQQQ 三轨 MA200 策略
export interface Ma200Line {
  level: number;
  price: number;
  distancePct: number;
}

export interface Ma200StatePoint {
  day: string;
  state: number;
  position: string;
}

export interface Ma200TrendResponse {
  code: number;
  message: string;
  data: {
    symbol: {
      qqq: {
        price: number;
        changePct: number | null;
        ma200: number | null;
        ratio: number | null;
      };
      tqqq: {
        price: number | null;
        changePct: number | null;
      };
    };
    state: {
      current: number;
      currentName: string;
      previous: number;
      previousName: string;
      changed: boolean;
    };
    advice: {
      action: string;
      target: string;
      detail: string;
    };
    lines: {
      lower?: Ma200Line;
      upperExit?: Ma200Line;
      upperEntry?: Ma200Line;
    };
    params: {
      lowerLine: number;
      upperEntry: number;
      upperExit: number;
      maPeriod: number;
    };
    stateHistory: Ma200StatePoint[];
    timestamp: string;
    quoteTime: string;
    isAfterHours: boolean;
    dataSource: string;
    historyUpdated: string;
    realtimeOk: boolean;
    /** 历史日线是否已过期（距最新交易日超过 5 天） */
    historyStale?: boolean;
    /** 最新交易日距今天数 */
    historyAgeDays?: number | null;
    /** 最近一次自动同步历史日线是否成功 */
    historySyncOk?: boolean;
    /** 同步失败原因 */
    historySyncError?: string | null;
  };
}

export function getMa200TrendStrategy(): Promise<Ma200TrendResponse> {
  return fetchAPI<Ma200TrendResponse>('/api/strategy/ma200-trend');
}

// 创业红利轮动策略：创业板指 / 中证红利 比值择时
export interface CybDividendPoint {
  day: string;
  ratio: number;
  growth: number;
  dividend: number;
  state: string;
}

// 股债收益差
/** 股债收益差分档：按历史分位给曲线染色 */
export type SpreadBand = 'red' | 'yellow' | 'deepblue' | 'skyblue' | 'green';

export interface SpreadBandDef {
  /** 分位下界（含） */
  lo: number;
  /** 分位上界（不含，最后一档含 100） */
  hi: number;
  band: SpreadBand;
  /** 该档对应的贵/便宜语义，如「最便宜」 */
  meaning?: string;
}

export interface SpreadPoint {
  day: string;
  spread: number;
  ep: number;
  y10: number;
  /** 该日差值在当前窗口内的分位（0~100） */
  pct?: number | null;
  /** 分位对应的分档色 */
  band?: SpreadBand | null;
}

export interface SpreadStats {
  mean: number;
  std: number;
  plus1: number;
  minus1: number;
  max: number;
  min: number;
  current: number;
  /** 当前值在当前窗口内的分位 */
  percentile: number;
  samples?: number;
  start?: string;
  end?: string;
  band?: SpreadBand;
  /** 贵/便宜语义，如「偏便宜」 */
  bandMeaning?: string;
}

export interface SpreadPercentileThresholds {
  p10: number;
  p30: number;
  p70: number;
  p90: number;
}

/** 一个时间窗口（10年 / 5年）下的完整数据：分位、分档、统计量都按该窗口自己的样本重算 */
export interface SpreadWindow {
  years: number;
  points: SpreadPoint[];
  stats: SpreadStats;
  percentileThresholds: SpreadPercentileThresholds;
}

export interface SpreadOption {
  key: string;
  name: string;
  points: SpreadPoint[];
  /** 数据来源，如「中证指数官网」 */
  source?: string;
  /** 是否为推算值（非官方直接提供） */
  estimated?: boolean;
  /** 是否包含当日实时数据（盘中刷新 PE） */
  live?: boolean;
  /** 数据滞后交易日数，>0 时前端标注「数据滞后N日」 */
  staleDays?: number;
  /** 该标的实际最新数据日期 */
  latestDay?: string;
  /** 分档定义，前端据此渲染图例 */
  bands?: SpreadBandDef[];
  /** 多窗口数据：10年 / 5年 各自独立算分位 */
  windows?: Record<string, SpreadWindow>;
  /** 兼容字段：等同 windows['10y'] */
  percentileThresholds?: SpreadPercentileThresholds;
  stats: SpreadStats;
}

export interface SpreadData {
  definition: string;
  options: SpreadOption[];
  default: string;
  years: number;
  /** 数据源不可用时的原因（此时 options 为空） */
  error?: string;
}

export interface CybDividendResponse {
  code: number;
  message: string;
  data: {
    growth: {
      symbol: string;
      name: string;
      price: number;
      changePct: number | null;
    };
    dividend: {
      symbol: string;
      name: string;
      price: number;
      changePct: number | null;
    };
    ratio: number;
    day: string;
    state: string;
    stateYesterday: string;
    stateChanged: boolean;
    action: string;
    reason: string;
    percentile: number | null;
    lines: {
      sweepBottom: number;
      opportunity: number;
      watch: number;
      alert: number;
      escapeTop: number;
    };
    stateOrder: string[];
    distribution: Record<string, number>;
    series: CybDividendPoint[];
    params: {
      lookbackYears: number;
      points: number;
    };
    timestamp: string;
    realtimeOk: boolean;
    dataSource: string;
    spread?: SpreadData | null;
  };
}

export function getCybDividendStrategy(): Promise<CybDividendResponse> {
  return fetchAPI<CybDividendResponse>('/api/strategy/cyb-dividend');
}

// ===== 国家队监控 =====

export interface NationalTeamEtf {
  symbol: string;
  name: string;
  date: string;
  price: number | null;
  /** 昨收价 */
  prevClose: number | null;
  /** 今日涨跌幅 %（红涨绿跌） */
  changePct: number | null;
  /** 今日累计成交额（元） */
  todayAmount: number;
  /** 近5日同进度基准成交额（元） */
  baseAmount: number | null;
  /** 近20日同进度基准成交额（元） */
  baseAmountSlow: number | null;
  /** 量比（vs 近5日基准，基于成交额） */
  ratio: number | null;
  /** 量比（vs 近20日基准，参考） */
  ratioSlow: number | null;
  /** 同时刻历史分位 0~1（参考） */
  percentile: number | null;
  state: string;
  basis: string;
  lastBar: string;
  baseMode?: string;
  baseNote?: string;
  baseDays?: number;
  baseDaysSlow?: number;
  error?: string;

  /** 一级市场最新一日净申赎金额（元，正=净申购，负=净赎回）。份额 T+1 披露 */
  netAmount?: number | null;
  /** 最新一日净申赎份额（份，正=净申购，负=净赎回）。交易所官方口径，不受单价影响 */
  netShares?: number | null;
  /** 近 5 日累计净申赎金额（元） */
  net5Amount?: number | null;
  /** 近 5 日累计净申赎份额（份） */
  net5Shares?: number | null;
  /** 净申赎在一级市场近 60 日中的分位 0~1（0.95 = 申购强度超过历史 95% 的交易日） */
  netPercentile?: number | null;
  /** 净申赎对应的份额日期 YYYYMMDD */
  netAsOf?: string | null;
  /** 实际参与分位计算的交易日数 */
  netDays?: number | null;
  /** 数据不足时的说明（如深市需累积） */
  netNote?: string;
}

export interface NationalTeamGroup {
  index: string;
  state: string;
  avgRatio: number | null;
  alertCount: number;
  strongCount: number;
  totalCount: number;
  etfs: NationalTeamEtf[];
}

/** 一级市场资金总额曲线上的一个交易日：Δ份额 × 收盘价，全样本加总 */
export interface NationalTeamFlowPoint {
  /** YYYYMMDD */
  date: string;
  /** 当日合计净申购（元，正=净申购） */
  net: number;
  /** 自 2024-01 起的累计净申购（元） */
  cum: number;
  /** 当日有份额变动的 ETF 只数（2024-10 前是 14 只，之后 18 只） */
  cover: number;
}

export type FlowDir = 'buy' | 'sell';

/** 叠加在资金曲线上的对照指数（创业板指 / 万得全A） */
export interface NationalTeamIndices {
  /** 代码 → 显示名，如 { '399006': '创业板指' } */
  names: Record<string, string>;
  /** 逐日点位，按日期升序；某只指数个别日期缺失时后端已用前值补齐 */
  series: Array<{ date: string } & Record<string, number | string>>;
}

export interface NationalTeamFlow {
  series: NationalTeamFlowPoint[];
  /** 「国家队在操作」的单日阈值（元）。买卖双向，±threshold 都算 */
  threshold: number;
  stats: {
    days: number;
    /** 历史上触发阈值的交易日数（买入 + 卖出） */
    activeDays: number;
    activeRate: number | null;
    /** 触发日中买入 / 卖出的天数 */
    buyDays: number;
    sellDays: number;
    /** 连续触发天数（截至最新一日，买卖都算） */
    streak: number;
    streakDir: FlowDir | null;
    lastActive: string | null;
    lastActiveDir: FlowDir | null;
    /** 近 20 个交易日里触发几天 */
    active20: number;
    todayNet: number | null;
    todayActive: boolean;
    todayDir: FlowDir | null;
    cum: number | null;
    maxNet: number | null;
    maxDay: string | null;
    minNet: number | null;
    minDay: string | null;
  };
  asOf: string | null;
  coverage: { first: string | null; last: string | null; days: number; symbols: number };
  backfill?: { running: boolean; lastMsg: string; lastCost: number | null } | null;
  /** 有沪市、缺深市的最近日期（深市 T+1 更晚披露），曲线停更时提示用 */
  pending?: string | null;
  /** 对照指数，旧数据可能没有这个字段 */
  indices?: NationalTeamIndices | null;
  updatedAt: string | null;
}

export interface NationalTeamResponse {
  code: number;
  message: string;
  data: {
    summary: {
      strongCount: number;
      alertCount: number;
      totalCount: number;
      maxRatio: number | null;
      avgRatio: number | null;
      /** 全样本合计净申赎（元，正=净申购） */
      netTotal: number | null;
      /** 全样本近 5 日累计净申赎（元） */
      netTotal5: number | null;
      /** 全样本合计净申赎份额（份），与金额对照看 */
      netSharesTotal?: number | null;
      /** 全样本近 5 日累计净申赎份额（份） */
      netSharesTotal5?: number | null;
      netInflowCount: number;
      netOutflowCount: number;
      /** 有净申赎数据的标的数（深市可能为 0） */
      netCount: number;
    };
    groups: NationalTeamGroup[];
    thresholds: { alert: number; strong: number };
    params: {
      baseDaysFast: number;
      baseDaysSlow: number;
      minBaseDays: number;
      netPctDays: number;
      netMinDays: number;
    };
    progress: number;
    usedMinutes: number;
    inSession: boolean;
    marketStatus: string;
    quoteDate: string | null;
    /** 行情源：'腾讯' / '新浪'；null 表示两源都失败 */
    quoteSource?: string | null;
    /** 两源都失败时的原因（页面据此显示红色提示条） */
    quoteError?: string | null;
    /** 有多少只因为报价过期被清空成「无数据」 */
    quoteStaleCount?: number;
    /** 过期原因的一句话说明（如「行情停在 09:30，今日收盘数据未到」） */
    quoteStaleNote?: string | null;
    /** 最新一根报价的时间点 HHMM */
    quoteLastBar?: string | null;
    /** 份额数据最新日期 YYYYMMDD */
    shareAsOf: string | null;
    /** 份额数据最早日期 YYYYMMDD（沪深披露时点不同，两端会差一天） */
    shareAsOfMin?: string | null;
    /** 份额历史累积天数 */
    shareDays: number | null;
    // 后台自动回补的状态：历史不足时脚本自己补，前端据此提示「回补中」
    shareBackfill?: { running: boolean; lastMsg: string; lastCost: number | null } | null;
    /** 一级市场资金总额历史曲线（2024-01 起逐日，含阈值统计） */
    flow?: NationalTeamFlow | null;
    timestamp: string;
    dataSource: string;
    costMs: number;
  };
}

export function getNationalTeam(): Promise<NationalTeamResponse> {
  return fetchAPI<NationalTeamResponse>('/api/strategy/national-team');
}

// ===== AI 轮动策略（稳健 / 均衡 / 激进三版本） =====

export interface AiRotationParamDoc {
  label: string;
  value: string;
  meaning: string;
}

export interface AiRotationHolding {
  code: string;
  name: string;
  weight: number;
  entryDate?: string;
  holdDays?: number;
  price?: number;
  changePct?: number | null;
  isDefensive: boolean;
  sourceBoard?: string | null;
  sourceBoardName?: string | null;
  proxyRet40?: number | null;
  proxyScore?: number | null;
}

export interface AiRotationOrder {
  side: '买入' | '清仓' | '加仓' | '减仓';
  code: string;
  name: string;
  fromWeight: number;
  toWeight: number;
}

export interface AiRotationAction {
  type: 'hold' | 'rebalance' | 'defend';
  label: string;
  changed: boolean;
  summary: string;
  orders: AiRotationOrder[];
}

export interface AiRotationRangeStats {
  startDate: string;
  endDate: string;
  totalReturn: number;
  cagr: number;
  volatility: number;
  sharpe: number;
  maxDrawdown: number;
  mddStart: string;
  mddEnd: string;
  winDayRate: number;
  rebalanceCount: number;
  benchReturn: number | null;
}

export interface AiRotationYearly {
  year: number;
  ret: number;
  mdd: number;
  benchRet: number | null;
}

export interface AiRotationTradeRecord {
  date: string;
  endDate?: string;
  holdDays?: number;
  returnPct?: number | null;
  isOpen?: boolean;
  sold: string[];
  bought: string[];
  target: string;
}

export interface AiRotationVersion {
  key: 'conservative' | 'balanced' | 'aggressive';
  name: string;
  subtitle: string;
  badge: string;
  tagline: string;
  paramsDoc: AiRotationParamDoc[];
  params: {
    enableBoardProxy: boolean;
    proxyLookback: number;
    proxyR2Floor?: number | null;
    reCapExecVol: boolean;
    enableDualGrowthSplit: boolean;
    r2Floor: number;
    volTarget: number | null;
  };
  currentHoldings: AiRotationHolding[];
  recommendedHoldings: AiRotationHolding[];
  action: AiRotationAction;
  backtest: {
    asOf: string;
    ranges: Record<'1y' | '3y' | '2020' | 'all', AiRotationRangeStats | null>;
    yearly: AiRotationYearly[];
    recentTrades: AiRotationTradeRecord[];
  };
}

export interface AiRotationCurvePoint {
  day: string;
  conservative: number;
  balanced: number;
  aggressive: number;
  hs300?: number;
}

export interface AiRotationBroadRow {
  code: string;
  name: string;
  isWildcard?: boolean;
  lookbackDays?: number;
  price: number;
  changePct: number | null;
  /** 当前生效主周期年化斜率（常态25日，全面深熊切换20日） */
  ann25: number | null;
  ann15: number | null;
  r2: number | null;
  effVol: number | null;
  dropLimit: number;
  allocStd: number;
  scoreStd: number | null;
  scoreAgg: number | null;
  status: string;
}

export interface AiRotationRegime {
  state: 'bull' | 'sideways' | 'bear';
  label: string;
  isDeepBear: boolean;
  isBull: boolean;
  activeLookback: number;
  normalLookback: number;
  bearLookback: number;
  maShort: number;
  maLong: number;
  hs300Price: number | null;
  hs300Ma60: number | null;
  hs300Ma120: number | null;
  hs300BelowBoth: boolean;
  cyPrice: number | null;
  cyMa60: number | null;
  cyMa120: number | null;
  cyBelowBoth: boolean;
  reason: string;
}

export interface AiRotationPoolItem {
  code: string;
  name: string;
  isFallback: boolean;
  price: number;
  changePct: number | null;
  ret40: number | null;
  r2_40?: number | null;
  ann15: number | null;
  score40: number | null;
  corr120: number | null;
  avgMoneyYi: number;
  status: string;
}

export interface AiRotationWildcardCandidate {
  code: string;
  name: string;
  ret60: number | null;
  vsGrowth: number | null;
}

export interface AiRotationWildcardCheck {
  activeCode: string | null;
  activeName: string | null;
  isBull: boolean;
  hs300Price: number | null;
  hs300Ma60: number | null;
  hs300Ma120: number | null;
  bestGrowthCode: string | null;
  bestGrowthName: string | null;
  bestGrowthRet60: number | null;
  leaderCode: string | null;
  leaderName: string | null;
  leaderRet60: number | null;
  leadMargin: number | null;
  reason: string;
  evalDate?: string;
  candidates: AiRotationWildcardCandidate[];
}

export interface AiRotationWildcardState {
  preset: string;
  mode: string;
  lookback: number;
  minRetPct: number;
  marginPct: number;
  freq: string;
  evalDate: string;
  activeCode: string | null;
  activeName: string | null;
  activeReason: string;
  liveCheck: AiRotationWildcardCheck;
}

export interface AiRotationDynamicWildcardPool {
  code: string;
  name: string;
  items: AiRotationPoolItem[];
}

export interface AiRotationResponse {
  code: number;
  message: string;
  data: {
    meta: {
      timestamp: string;
      quoteDate: string;
      quoteTime: string;
      prevConfirmedDate: string;
      isTradingDay: boolean;
      inSession: boolean;
      marketStatus: string;
      dataSource: string;
      universeCount: number;
      industryCount: number;
      backtestStart: string;
      backtestAsOf: string;
      backtestNote: string;
      costMs: number;
    };
    regime?: AiRotationRegime;
    wildcard?: AiRotationWildcardState;
    versions: AiRotationVersion[];
    equityCurve: AiRotationCurvePoint[];
    broadBoard: AiRotationBroadRow[];
    dynamicPools: {
      asOf: string;
      chinext: AiRotationPoolItem[];
      kc50: AiRotationPoolItem[];
      kc100: AiRotationPoolItem[];
      wildcard?: AiRotationDynamicWildcardPool | null;
    };
  };
}

export function getAiRotationStrategy(): Promise<AiRotationResponse> {
  return fetchAPI<AiRotationResponse>('/api/strategy/ai-rotation');
}

// ETF配置相关API
export interface EtfConfig {
  id: number;
  code: string;
  name: string;
  market: string;
  isActive: boolean;
}

export async function getEtfConfigs(): Promise<EtfConfig[]> {
  return fetchAPI<EtfConfig[]>('/api/etf-config');
}

export async function createEtfConfig(data: { code: string; name: string; market: string }): Promise<EtfConfig> {
  return fetchAPI<EtfConfig>('/api/etf-config', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateEtfConfig(id: number, data: { code?: string; name?: string; market?: string; isActive?: boolean }): Promise<EtfConfig> {
  return fetchAPI<EtfConfig>(`/api/etf-config/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

export async function deleteEtfConfig(id: number): Promise<void> {
  await fetchAPI<void>(`/api/etf-config/${id}`, {
    method: 'DELETE',
  });
}
