#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
完全按照聚宽算法实现的ETF动量计算
"""
import numpy as np
import math
import sys
import json
import os
import requests
import re
import time
import types
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone


def bj_now():
    """当前北京时间（naive datetime），避免 Docker UTC 容器时区错 8 小时。"""
    return datetime.now(timezone.utc).astimezone(
        timezone(timedelta(hours=8))
    ).replace(tzinfo=None)

# 配置文件路径
# 运行时数据目录：Docker 里由 ETF_DATA_DIR 指向持久卷（否则每次重建容器数据全丢），
# 裸机运行不设该变量，仍落在 backend/ 下。
DATA_DIR = os.environ.get('ETF_DATA_DIR') or os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CONFIG_FILE = os.path.join(DATA_DIR, 'etf_config.json')
# 历史数据缓存文件
HISTORY_CACHE_FILE = os.path.join(DATA_DIR, 'history_cache.json')

# 常驻 worker 进程内轻量缓存：复用 HTTP 连接池 + 当日历史 K 线缓存（实时价每次现拉绝不缓存）
_MEM_MOD = sys.modules.setdefault(
    '_momentum_jq_mem_cache_mod', types.ModuleType('_momentum_jq_mem_cache_mod')
)
_MEM = _MEM_MOD.__dict__

_REALTIME_PREFETCH = {}
_KLINE_TIMEOUT = 6


def _get_session():
    sess = _MEM.get('session')
    if sess is None:
        sess = requests.Session()
        adapter = requests.adapters.HTTPAdapter(pool_connections=16, pool_maxsize=32)
        sess.mount('http://', adapter)
        sess.mount('https://', adapter)
        _MEM['session'] = sess
    return sess


def prefetch_realtime(codes):
    """批量预取实时行情，一次请求拿回所有标的（复用长连接，绝不缓存）。"""
    global _REALTIME_PREFETCH
    if not codes:
        return {}
    try:
        syms = ','.join(f"{m}{c}" for m, c in codes)
        response = _get_session().get(f"https://qt.gtimg.cn/q={syms}", timeout=5)
        content = response.text
        cache = {}
        for sym, data_str in re.findall(r'v_(\w+)="([^"]*)"', content):
            if not data_str:
                continue
            try:
                fields = data_str.split('~')
                current = float(fields[3]) if fields[3] else 0
                change_pct = float(fields[32]) if len(fields) > 32 and fields[32] else 0
                today_high = float(fields[33]) if len(fields) > 33 and fields[33] else current
                today_low = float(fields[34]) if len(fields) > 34 and fields[34] else current
                trade_time = fields[30] if len(fields) > 30 and fields[30] else ''
                trade_date = (f'{trade_time[:4]}-{trade_time[4:6]}-{trade_time[6:8]}'
                              if len(trade_time) >= 8 else '')
                cache[sym] = (current, change_pct, today_high, today_low, trade_date)
            except (ValueError, IndexError):
                continue
        _REALTIME_PREFETCH = cache
        print(f"批量预取实时行情: {len(cache)}/{len(codes)} 只", file=sys.stderr)
        return cache
    except Exception as e:
        print(f"批量预取实时行情失败: {e}", file=sys.stderr)
        _REALTIME_PREFETCH = {}
        return {}


def get_realtime_price(market, code):
    """获取实时价格及今日最高/最低价。

    优先用 prefetch_realtime 的批量结果，避免逐只串行请求；
    未预取到时才回退到单只请求。
    """
    key = f"{market}{code}"
    if key in _REALTIME_PREFETCH:
        return _REALTIME_PREFETCH[key]
    try:
        url = f"https://qt.gtimg.cn/q={market}{code}"
        response = requests.get(url, timeout=5)
        content = response.text
        
        match = re.search(f'v_{market}{code}="([^"]+)"', content)
        if not match:
            return None, None, None, None, None
        
        data_str = match.group(1)
        fields = data_str.split('~')
        
        current = float(fields[3]) if fields[3] else 0
        pre_close = float(fields[4]) if fields[4] else 0
        change_pct = float(fields[32]) if len(fields) > 32 and fields[32] else 0
        today_high = float(fields[33]) if len(fields) > 33 and fields[33] else current
        today_low = float(fields[34]) if len(fields) > 34 and fields[34] else current
        # 腾讯时间字段（索引30），格式 YYYYMMDDHHMMSS
        trade_time = fields[30] if len(fields) > 30 and fields[30] else ''
        trade_date = f'{trade_time[:4]}-{trade_time[4:6]}-{trade_time[6:8]}' if len(trade_time) >= 8 else ''
        
        return current, change_pct, today_high, today_low, trade_date
    except Exception as e:
        print(f"获取实时价格失败: {e}", file=sys.stderr)
        return None, None, None, None, None

def load_history_cache():
    """加载历史数据缓存（优先命中进程内 mtime 校验缓存，避免每请求重读磁盘 11 次）。"""
    try:
        if os.path.exists(HISTORY_CACHE_FILE):
            mtime = os.path.getmtime(HISTORY_CACHE_FILE)
            mem = _MEM.get('history_cache')
            if mem and mem[0] == mtime:
                return mem[1]
            with open(HISTORY_CACHE_FILE, 'r', encoding='utf-8') as f:
                data = json.load(f)
            _MEM['history_cache'] = (mtime, data)
            return data
    except Exception as e:
        # 原来这里是裸 except: pass。文件被写坏时缓存全部静默消失，
        # 所有 K 线被迫重拉，表现是"某天突然整个策略打不开"，且没有任何线索。
        print(f"⚠ history_cache.json 读取失败（{type(e).__name__}: {e}），"
              f"本次按空缓存处理", file=sys.stderr)
    return {}

def save_history_cache(cache):
    """保存历史数据缓存（原子写并同步刷新进程内缓存）。"""
    try:
        tmp = f'{HISTORY_CACHE_FILE}.tmp.{os.getpid()}'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(cache, f, ensure_ascii=False)
        os.replace(tmp, HISTORY_CACHE_FILE)
        _MEM['history_cache'] = (os.path.getmtime(HISTORY_CACHE_FILE), cache)
    except Exception as e:
        print(f"保存历史缓存失败: {e}", file=sys.stderr)

def _rows_of(data, days):
    """统一成 {day, close, high, low} 列表"""
    return [{'day': it['day'], 'close': float(it['close']),
             'high': float(it['high']), 'low': float(it['low'])}
            for it in data[-days:]]


def _fetch_one_kline(market, code, days, today, cached_rows, cached_date):
    """单只 ETF 历史 K 线抓取（供并发调度；失败时自动用旧缓存兜底）。"""
    dead_until = _MEM.get('kline_dead_until', 0.0)
    if dead_until and time.time() < dead_until and len(cached_rows) >= days:
        return None, _rows_of(cached_rows, days)

    symbol = f"{market}{code}"
    url = (f"http://proxy.finance.qq.com/ifzqgtimg/appstock/app/fqkline/get"
           f"?param={symbol},day,,,{days + 30},qfq")
    err = ''
    try:
        response = _get_session().get(url, timeout=_KLINE_TIMEOUT)
        if response.status_code != 200:
            err = f'HTTP {response.status_code}'
        else:
            result = response.json()
            node = (result.get('data') or {}).get(symbol) or {}
            klines = node.get('qfqday') or node.get('day') or []
            if not klines:
                err = '返回数据为空'
            else:
                data = [{'day': k[0], 'close': k[2], 'high': k[3],
                         'low': k[4], 'open': k[1], 'volume': k[5]}
                        for k in klines]
                _MEM['kline_fails'] = 0
                return {'date': today, 'data': data}, _rows_of(data, days)
    except Exception as e:
        err = f'{type(e).__name__}: {e}'

    fails = _MEM.get('kline_fails', 0) + 1
    _MEM['kline_fails'] = fails
    if fails >= 2:
        _MEM['kline_dead_until'] = time.time() + 300
        print(f"⚠ K线接口连续失败 {fails} 次，熔断 5 分钟，期间只用本地缓存", file=sys.stderr)

    if len(cached_rows) >= days:
        print(f"⚠ {code} 拉取失败（{err}），用 {cached_date} 的旧缓存兜底（{len(cached_rows)} 条）", file=sys.stderr)
        return None, _rows_of(cached_rows, days)

    print(f"获取历史数据失败 {code}: {err}", file=sys.stderr)
    return None, []


def get_historical_prices(market, code, days=30, cache=None, auto_save=True):
    """获取历史K线数据（按天缓存 + 旧缓存兜底）。"""
    today = bj_now().strftime('%Y-%m-%d')
    cache_key = f"{market}_{code}"

    if cache is None:
        cache = load_history_cache()
    cached = cache.get(cache_key) or {}
    cached_rows = cached.get('data') or []
    cached_date = cached.get('date') or ''

    if cached_date == today and len(cached_rows) >= days:
        return _rows_of(cached_rows, days)

    new_entry, rows = _fetch_one_kline(market, code, days, today, cached_rows, cached_date)
    if new_entry is not None:
        cache[cache_key] = new_entry
        if auto_save:
            save_history_cache(cache)
    return rows


def load_config():
    """加载ETF配置和基金数据（全并发预取实时价 + 缺失历史K线 + 场外基金估值，单次读写缓存）。"""
    today_str = bj_now().strftime('%Y-%m-%d')
    config_path = CONFIG_FILE
    if not os.path.exists(config_path):
        script_dir = os.path.dirname(os.path.abspath(__file__))
        config_path = os.path.join(script_dir, '..', 'etf_config.json')
    with open(config_path, 'r', encoding='utf-8') as f:
        config = json.load(f)

    # 一次读入历史缓存（命中进程内存时 0ms）
    cache = load_history_cache()
    cache_dirty = False

    # 将全部需要联网的任务放入同一个线程池一次性并发发出：
    #   1) 腾讯批量实时行情（10只一次请求）
    #   2) 天天基金实时估值（023350）
    #   3) 当天尚未缓存的 ETF 历史 K 线（热态时为 0 个，冷态/跨天时 10 只并行）
    #   4) 当天尚未缓存的基金历史净值（热态时为 0 个，冷态时仅拉最新 1 页）
    hist_results = {}
    need_hist = []
    for item in config:
        code, market = item['code'], item['market']
        ck = f"{market}_{code}"
        ent = cache.get(ck) or {}
        c_rows = ent.get('data') or []
        if ent.get('date') == today_str and len(c_rows) >= 35:
            hist_results[code] = _rows_of(c_rows, 35)
        else:
            need_hist.append((market, code, ck, c_rows, ent.get('date') or ''))

    fund_ck = f'fund_{FUND_CODE}'
    fund_ent = cache.get(fund_ck) or {}
    fund_cached_rows = fund_ent.get('data') or []
    need_fund_nav = not (fund_ent.get('date') == today_str and len(fund_cached_rows) >= 35)
    fund_data = (
        [{'day': d['day'], 'close': float(d['close']), 'high': float(d['close']), 'low': float(d['close'])}
         for d in fund_cached_rows[-35:]]
        if not need_fund_nav else []
    )

    max_w = min(14, 2 + len(need_hist) + (1 if need_fund_nav else 0))
    with ThreadPoolExecutor(max_workers=max_w) as ex:
        fut_rt = ex.submit(prefetch_realtime, [(it['market'], it['code']) for it in config])
        fut_fund_rt = ex.submit(get_fund_realtime)
        fut_hists = {
            ex.submit(_fetch_one_kline, mkt, c, 35, today_str, cr, cd): (c, ck)
            for mkt, c, ck, cr, cd in need_hist
        }
        fut_fund_nav = (
            ex.submit(_fetch_fund_nav_fresh, 35, today_str, fund_cached_rows)
            if need_fund_nav else None
        )

        fut_rt.result()
        fund_current, fund_pct = fut_fund_rt.result()

        for fut, (c, ck) in fut_hists.items():
            try:
                new_ent, rows = fut.result()
                hist_results[c] = rows
                if new_ent is not None:
                    cache[ck] = new_ent
                    cache_dirty = True
            except Exception as e:
                print(f"并发拉取 {c} 历史失败: {e}", file=sys.stderr)
                hist_results[c] = []

        if fut_fund_nav is not None:
            try:
                new_fund_ent, fund_data = fut_fund_nav.result()
                if new_fund_ent is not None:
                    cache[fund_ck] = new_fund_ent
                    cache_dirty = True
            except Exception as e:
                print(f"并发拉取基金 {FUND_CODE} 失败: {e}", file=sys.stderr)

    if cache_dirty:
        save_history_cache(cache)

    etfs = {}
    last_trade_date = today_str
    for item in config:
        code = item['code']
        market = item['market']
        name = item['name']
        data = hist_results.get(code) or []
        if not data:
            continue
        current_price, today_pct, today_high, today_low, trade_date = get_realtime_price(market, code)
        if trade_date:
            last_trade_date = trade_date
        # 仅当腾讯API日期与K线最新日期一致时（即当天有交易数据），才更新实时数据
        if current_price and trade_date and data[-1]['day'] == trade_date:
            data[-1] = {'day': data[-1]['day'], 'close': current_price, 'high': today_high or data[-1]['high'], 'low': today_low or data[-1]['low']}
        elif current_price and trade_date and trade_date > data[-1]['day']:
            data.append({'day': trade_date, 'close': current_price, 'high': today_high or current_price, 'low': today_low or current_price})
        etfs[code] = {'code': code, 'name': name, 'data': data, 'today_pct': today_pct}

    if fund_data:
        fund_trade_date = fund_data[-1]['day']
        if fund_current and fund_current > 0 and fund_trade_date == today_str:
            fund_data[-1] = {'day': fund_data[-1]['day'], 'close': fund_current, 'high': fund_current, 'low': fund_current}
        elif fund_current and fund_current > 0 and today_str > fund_trade_date and last_trade_date == today_str:
            fund_data.append({'day': today_str, 'close': fund_current, 'high': fund_current, 'low': fund_current})
        else:
            fund_pct = None
        etfs[FUND_CODE] = {'code': FUND_CODE, 'name': FUND_NAME, 'data': fund_data, 'today_pct': fund_pct}
    return etfs

# ====== 场外基金数据源（微盘股替代） ======
FUND_CODE = '023350'
FUND_NAME = '诺安多策略混合C'


def _fetch_fund_nav_fresh(days, today, fallback_rows):
    """东财 lsjz 单页上限 20 条，仅并发拉取所需最新 2 页（40 条 ≥ 35 日），不再翻遍历史全部页。"""
    try:
        headers = {'User-Agent': 'Mozilla/5.0', 'Referer': 'https://fund.eastmoney.com/'}
        sess = _get_session()
        n_pages = max(2, (days + 19) // 20)

        def _get_page(pg):
            url = f'https://api.fund.eastmoney.com/f10/lsjz?fundCode={FUND_CODE}&pageIndex={pg}&pageSize=20'
            r = sess.get(url, headers=headers, timeout=5)
            return pg, (r.json().get('Data') or {}).get('LSJZList') or []

        by_page = {}
        with ThreadPoolExecutor(max_workers=min(4, n_pages)) as ex:
            for pg, items in ex.map(_get_page, range(1, n_pages + 1)):
                by_page[pg] = items

        seen = set()
        all_data = []
        for pg in range(1, n_pages + 1):
            for item in by_page.get(pg) or []:
                day = item.get('FSRQ')
                close = float(item['DWJZ'])
                if day and close > 0 and day not in seen:
                    seen.add(day)
                    all_data.append({'day': day, 'close': close, 'high': close, 'low': close})
        if all_data:
            all_data.sort(key=lambda x: x['day'])
            return (
                {'date': today, 'data': all_data},
                [{'day': d['day'], 'close': float(d['close']), 'high': float(d['close']), 'low': float(d['close'])}
                 for d in all_data[-days:]],
            )
    except Exception as e:
        print(f'基金{FUND_CODE}数据获取失败: {e}', file=sys.stderr)
    if fallback_rows:
        return None, [
            {'day': d['day'], 'close': float(d['close']), 'high': float(d['close']), 'low': float(d['close'])}
            for d in fallback_rows[-days:]
        ]
    return None, []


def get_fund_nav_data(days=35):
    """从天天基金获取基金净值数据（兼容外部单测调用）。"""
    today = bj_now().strftime('%Y-%m-%d')
    cache_key = f'fund_{FUND_CODE}'
    cache = load_history_cache()
    cached = cache.get(cache_key) or {}
    c_rows = cached.get('data') or []
    if cached.get('date') == today and len(c_rows) >= days:
        return [{'day': d['day'], 'close': float(d['close']), 'high': float(d['close']), 'low': float(d['close'])} for d in c_rows[-days:]]
    new_ent, rows = _fetch_fund_nav_fresh(days, today, c_rows)
    if new_ent is not None:
        cache[cache_key] = new_ent
        save_history_cache(cache)
    return rows


def get_fund_realtime():
    """从天天基金获取基金实时估值（短超时 2.5s，避免池外参考标的拖慢整页）。"""
    try:
        headers = {'User-Agent': 'Mozilla/5.0', 'Referer': 'https://fund.eastmoney.com/'}
        url = f'https://fundgz.1234567.com.cn/js/{FUND_CODE}.js'
        r = _get_session().get(url, headers=headers, timeout=2.5)
        text = r.text.strip()
        if text.startswith('jsonpgz('):
            data = json.loads(text[8:-2])
            return float(data.get('gsz', 0) or 0), float(data.get('gszzl', 0) or 0)
        return None, None
    except Exception:
        return None, None


def calculate_momentum(price_data):
    """计算动量得分：线性加权回归 + R²稳定性"""
    y = np.log(price_data)
    x = np.arange(len(y))
    weights = np.linspace(1, 2, len(y))
    slope, intercept = np.polyfit(x, y, 1, w=weights)
    
    # R² 稳定性
    ss_res = np.sum(weights * (y - (slope * x + intercept)) ** 2)
    ss_tot = np.sum(weights * (y - np.mean(y)) ** 2)
    r_squared = 1 - ss_res / ss_tot if ss_tot else 0
    
    # 综合得分 = 年化(slope*250转指数) * R²
    ann_return = math.exp(slope * 250) - 1
    score = ann_return * r_squared
    return score, r_squared, ann_return, slope

def get_daily_history(data, lookback_days=25):
    """计算最近10个交易日每日快照：收益得分、MA10、MA20等"""
    history = []
    total = len(data)
    for i in range(10):
        end_idx = -i if i > 0 else total
        start_idx = end_idx - lookback_days - 1
        # 转正索引判断是否有效
        s = start_idx if start_idx >= 0 else total + start_idx
        e = end_idx if end_idx >= 0 else total + end_idx
        if s < 0 or s >= e:
            break
        day_data = data[s:e]
        prices = np.array([d['close'] for d in day_data])
        score, r_squared, ann_return, _ = calculate_momentum(prices)
        prev_close = day_data[-2]['close'] if len(day_data) >= 2 else day_data[-1]['close']
        change = round((prices[-1] / prev_close - 1) * 100, 2) if prev_close else 0
        history.append({
            'day': day_data[-1]['day'],
            'price': round(prices[-1], 4),
            'change': change,
            'score': round(score, 4),
            'rSquared': round(r_squared, 4),
            'annualReturn': round(ann_return, 4),
        })
    return history

# ============== 建议持仓候选池 ==============
# 只有这 7 只里分数最高的一只会被选为「建议持仓」：
#   城投债（防守）、纳指（海外）、黄金（避险）、
#   创业板 / 科创50 / 科创100 / 科创200（A 股成长）
# 池外的标的（红利低波、豆粕、恒生科技、场外基金等）照常算分、照常展示，
# 但不参与推荐——不同风险属性的品种混在一个动量榜里，第一名往往不是
# 真正想上仓的那只，只适合当参考分看。
RECOMMENDABLE_CODES = {
    '511220',   # 城投债ETF
    '513100',   # 纳指ETF
    '518880',   # 黄金ETF
    '159915',   # 创业板ETF
    '588000',   # 科创50ETF
    '588220',   # 科创100
    '588230',   # 科创200
}


def get_metrics(etf_info, lookback_days=25, min_ann_return=-0.1, loss_limit=0.97):
    """
    完全按照聚宽算法实现的动量计算

    注意：prices 是 lookback_days + 1 个数据点（26个），动量计算使用全部数据

    Args:
        etf_info: ETF信息字典，包含code、name和data
        lookback_days: 动量计算周期（默认25）
        min_ann_return: 「收益得分」（年化收益）下限，达标才进建议持仓（默认 -0.1）
        loss_limit: 近3日单日跌幅限制（默认0.97，即3%）

    Returns:
        dict: 包含动量得分、稳定性、价格、涨跌幅、状态等
    """
    try:
        data = etf_info['data']
        if len(data) < lookback_days + 1:
            return None

        # 1. 基础数据提取
        # 关键：提取 lookback_days + 1 个数据点（26个）
        # 注意：这里 prices 包含26个数据，全部用于动量计算
        data_slice = data[-(lookback_days + 1):]
        prices = np.array([d['close'] for d in data_slice])  # 26个数据点

        current_price = prices[-1]  # 最后一个数据作为当前价格
        # 优先使用腾讯财经的实时涨跌幅（更准确），否则用K线数据计算
        today_pct = etf_info.get('today_pct')
        if today_pct is None:
            last_close = data[-2]['close']  # 昨日收盘价
            today_pct = (current_price / last_close - 1) * 100  # 今日涨跌幅

        # 2. 动量得分 & 稳定性计算 (线性加权回归)
        # 使用全部26个数据点进行动量计算
        score, r_squared, ann_return, slope = calculate_momentum(prices)

        # 3. 状态判定
        status = "正常"
        # 风控：检查最后3个单日跌幅
        ratios = [prices[-1]/prices[-2], prices[-2]/prices[-3], prices[-3]/prices[-4]]
        if min(ratios) < loss_limit:
            status = "⚠️ 跌幅拦截"
            score = -0.01
        elif ann_return < -0.05:
            status = "分值过低"

        # 3. 预估动量得分 & 预估收益得分
        # 假设明天价格不变，去掉最老的价格，加上当前价格，重新计算
        estimated_prices = np.append(prices[1:], current_price)
        estimated_score, _, estimated_ann_return, _ = calculate_momentum(estimated_prices)

        # 4. 均线计算（直接用 data 中已有的收盘价）
        all_closes = [d['close'] for d in data]
        ma10 = float(np.mean(all_closes[-10:])) if len(all_closes) >= 10 else None
        ma20 = float(np.mean(all_closes[-20:])) if len(all_closes) >= 20 else None

        # 5. ENE 轨道 (N=10, M1=11, M2=9)
        # MA10 × 1.11 = 上轨, MA10 × 0.91 = 下轨
        ma10_ene = float(np.mean(all_closes[-10:])) if len(all_closes) >= 10 else None
        if ma10_ene is not None:
            ene_upper = round(ma10_ene * 1.11, 3)
            ene_lower = round(ma10_ene * 0.91, 3)
            ene_dist_upper = round((ene_upper - current_price) / current_price * 100, 2)
            ene_dist_lower = round((current_price - ene_lower) / current_price * 100, 2)
            ene_warn_upper = ene_dist_upper <= 1.0
            ene_warn_lower = ene_dist_lower <= 1.0
        else:
            ene_upper = ene_lower = ene_dist_upper = ene_dist_lower = None
            ene_warn_upper = ene_warn_lower = False

        # 7. ATR20 & 5日最高价距 2 倍 / 3 倍 ATR
        atr20 = None
        atr_two_support = None
        atr_three_support = None
        atr_distance = None
        atr_alarm = False
        atr_three_distance = None
        atr_three_alarm = False
        five_day_high = None
        if len(data) >= 21 and all('high' in d and 'low' in d for d in data):
            tr_values = []
            for i in range(1, len(data)):
                h = data[i]['high']
                l = data[i]['low']
                pc = data[i-1]['close']
                tr = max(h - l, abs(h - pc), abs(l - pc))
                tr_values.append(tr)
            if len(tr_values) >= 20:
                atr20 = round(float(np.mean(tr_values[-20:])), 4)
                highs_5 = [d['high'] for d in data[-5:]]
                five_day_high = round(max(highs_5), 3)
                atr_two_support = round(five_day_high - 2 * atr20, 3)
                atr_distance = round((current_price - atr_two_support) / current_price * 100, 2)
                atr_alarm = bool(current_price < atr_two_support)
                # 3 倍 ATR 支撑：从同一高点再往下多减一个 ATR，位置更低、更宽松
                atr_three_support = round(five_day_high - 3 * atr20, 3)
                atr_three_distance = round((current_price - atr_three_support) / current_price * 100, 2)
                atr_three_alarm = bool(current_price < atr_three_support)

        return {
            'code': etf_info['code'],
            'name': etf_info['name'],
            # 是否属于「建议持仓」候选池。池外标的照常算分展示，但不参与推荐。
            'recommendable': etf_info['code'] in RECOMMENDABLE_CODES,
            'score': round(score, 4),
            'estimated_score': round(estimated_score, 4),
            'r_squared': round(r_squared, 3),
            'price': round(current_price, 3),
            'today_pct': round(today_pct, 2),
            'status': status,
            'ann_return': round(ann_return, 4),
            'estimated_ann_return': round(estimated_ann_return, 4),
            'slope': round(slope, 6),
            'ma10': round(ma10, 3) if ma10 is not None else None,
            'ma20': round(ma20, 3) if ma20 is not None else None,
            'below_ma10': bool(ma10 is not None and current_price < ma10),
            'below_ma20': bool(ma20 is not None and current_price < ma20),
            'ene_upper': ene_upper,
            'ene_lower': ene_lower,
            'ene_dist_upper': ene_dist_upper,
            'ene_dist_lower': ene_dist_lower,
            'ene_warn_upper': bool(ene_warn_upper),
            'ene_warn_lower': bool(ene_warn_lower),
            'atr20': atr20,
            'five_day_high': five_day_high,
            'atr_two_support': atr_two_support,
            'atr_distance': atr_distance,
            'atr_alarm': bool(atr_alarm),
            'atr_three_support': atr_three_support,
            'atr_three_distance': atr_three_distance,
            'atr_three_alarm': bool(atr_three_alarm),
            'closes': [{'day': d['day'], 'close': d['close']} for d in data_slice[-10:]],
            'daily_history': get_daily_history(data, lookback_days)
        }
    except Exception as e:
        import traceback
        traceback.print_exc()
        return None

def main():
    """主函数"""
    # 参数
    lookback_days = int(sys.argv[1]) if len(sys.argv) > 1 else 25
    # argv[2] 是「收益得分」下限（年化收益，小数形式，-0.1 = -10%）
    min_ann_return = float(sys.argv[2]) if len(sys.argv) > 2 else -0.1
    loss_limit = float(sys.argv[3]) if len(sys.argv) > 3 else 0.97

    # 加载数据
    etfs = load_config()

    # 计算所有ETF的指标
    results = []
    for code, etf_info in etfs.items():
        metrics = get_metrics(etf_info, lookback_days, min_ann_return, loss_limit)
        if metrics:
            results.append(metrics)

    # 排序：候选池内的排前面，池内池外各自按「收益得分」（年化收益）降序。
    # 不用动量得分（score = 年化收益 × R²）排序——R² 会把走势不够顺滑、
    # 但实际涨幅更高的标的压到后面，与卡片上第一眼看到的收益得分对不上。
    # 池外标的沉到最后，一眼能看出是参考分。
    results.sort(key=lambda x: (not x.get('recommendable'), -(x.get('ann_return') or 0)))

    # 建议持仓只在候选池内、且状态正常的标的里取「收益得分」最高的那只
    #（pickable 继承上面的排序，所以正好是列表里第一只合格的）。
    # 池外标的分数再高也进不了建议——它们只作分数参考。
    #
    # 门槛用「收益得分」ann_return（年化收益），不是动量得分 score：
    # 卡片上第一眼看到的就是收益得分，用它做门槛才和页面口径一致。
    valid_etfs = [r for r in results
                  if r.get('ann_return') is not None and r['ann_return'] >= min_ann_return]
    pickable = [r for r in valid_etfs if r.get('recommendable') and r.get('status') == '正常']
    recommend = pickable[0]['code'] if pickable else None

    # 输出结果
    # 一只都没算出来时必须说清原因。原来照样返回 code=200 + 空 etfs，
    # 上层只能回一句笼统的「未能获取ETF策略数据」，看不出是数据源挂了还是配置空了。
    if not results:
        output = {
            'code': 500,
            'message': (f'未能获取ETF策略数据：{len(etfs)} 只标的的历史K线全部为空'
                        f'（腾讯K线接口不可用，且本地无可用缓存）。'
                        f'配置数 {len(etfs)}，请检查 history_cache.json 与网络'),
            'data': None,
        }
        print(json.dumps(output, ensure_ascii=False, indent=2))
        return

    output = {
        'code': 200,
        'message': 'success',
        'data': {
            'etfs': results,
            'recommend': recommend,
            'summary': {
                'total': len(results),
                # 收益得分达标的数量（含池外，仅作参考）
                'valid': len(valid_etfs),
                # 真正能进建议持仓的：池内 + 达标 + 状态正常
                'pickable': len(pickable),
                'recommendable': len([r for r in results if r.get('recommendable')]),
                'filtered': len([r for r in results if r['status'] != '正常']),
                # 下发给前端展示规则，改参数不用再改前端文案
                'min_ann_return': min_ann_return
            }
        }
    }

    print(json.dumps(output, ensure_ascii=False, indent=2))

if __name__ == '__main__':
    main()
