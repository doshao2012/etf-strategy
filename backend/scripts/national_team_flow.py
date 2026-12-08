#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
国家队一级市场净申购资金总额（2024-01 起逐日历史）

和其他两条线的分工：
    量比（monitor_national_team）看二级市场成交额放大——谁都能放大，量化、套利、
    散户跟风都算；份额净申赎（etf_share_flow）看单只 ETF 的一级市场申赎。
    本模块把监控池里所有宽基 ETF 的「Δ份额 × 当日收盘价」按日加总，得到一条
    「当日一级市场净申购资金总额」的连续曲线，回答两个问题：
        今天到底有没有大资金在申购？历史上哪几天是真干活？

    份额是一级市场口径，散户买不到——只能通过做市商申购，单笔通常上亿，
    这是汇金/证金这类资金进场的标准路径。所以这条曲线比成交额干净得多：
    2024-02-06、2024-09-24 之后那种量级，在曲线上是一眼能看出来的尖峰。

口径与三个必须避开的坑：
    1) 金额 = Δ份额 × 当日收盘价（ETF 净值≈收盘价）。申赎按 T 日净值成交，
       这里用收盘价近似，方向和量级准确，绝对值和基金公司口径差几个百分点。
    2) 每只 ETF 的**首个份额日**不计入。新发 ETF 成立首日会有一笔募集规模的
       份额跳变（中证A500ETF 2024-10 首发就有几百亿），那是发行不是国家队买入，
       计进去会造出一根假尖峰。
    3) 中间缺一天（停牌/未披露）就跳过这次变动，**不跨日合并**。跨日合并会把
       两天的申赎算成一天的巨量，直接顶穿阈值。
    4) 只用不复权收盘价。份额是实际份额，配前复权价会把历史金额系统性算低
       （宽基 ETF 每年分红 1~2%，前复权价在 2024 年那段会低 3~5%）。

历史回补（实测，2026-12）：
    上交所 query.sse.com.cn 逐日接口可回溯到 2024 年及更早，0.1s/天、8 并发，
    700 个交易日约 10 秒；
    深交所 scsj_fund_jjgm 区间导出，**45 天一段**（90 天段在 2024 年数据上会整体
    失败，45 天稳定），4 并发，16 段约 5 秒。
    两端都只在本地有缺口时才请求，补完落盘；之后每天只补新增的一两天。

存储：
    national_team_flow.json，只存关注标的的份额与收盘价
    （20 只 × 700 天 ≈ 600KB）。不复用 share_history.json——那是全市场 900 只、
    只有 60 天，既装不下长历史，也没必要每次都读写全市场。
"""
import json
import os
import sys
import threading
import time
from datetime import datetime, timedelta, timezone

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# 运行时数据目录：Docker 里由 ETF_DATA_DIR 指向持久卷（否则重建容器历史全丢）
DATA_DIR = os.environ.get('ETF_DATA_DIR') or BASE_DIR
FLOW_FILE = os.path.join(DATA_DIR, 'national_team_flow.json')

# 统计起点：2024-01-01。再往前份额接口也能取，但没有必要——这一轮国家队
# 进场从 2024-02 开始，2024 年初的基线足够把"平时有多少日常申赎"标定出来。
HISTORY_START = '20240101'

# 「国家队在操作」的单日阈值（全样本合计净申赎，元）。**买卖双向**：
#   net >= +50 亿 视为买入，net <= -50 亿 视为卖出，两者都算一次操作。
# 定 50 亿的依据（2024-01~2026-12 实测 705 个交易日，见 --stats）：
#   日净申购中位数 -1.8 亿，|净申赎| 的 50 分位 41 亿、70 分位 78 亿。
#   50 亿≈双向 44% 的交易日（买 160 天 / 卖 150 天），峰值是 2025-04-08
#   的 +1018 亿和另一端的 -1393 亿。
#   这是"看到资金在动"的档位，不是"罕见信号"的档位：宽基 ETF 每天套利、
#   做市的申赎本身就有几十亿，所以 50 亿更像一条分界线——超过它的日子，
#   量级已经从日常噪声抬到了真金白银搬仓。要看极端日子就把阈值往上调。
#   注意是 18 只宽基的合计口径，相对 1.5 万亿的池子只是 0.3%，并不算大。
FLOW_ALERT = 50e8

# 叠加对照的指数。跟资金曲线同屏看，用来判断「这笔钱进来之后指数怎么走」。
#   399006 创业板指 —— 用户持仓的直接对照
#   000985 中证全指 —— 万得全A（881001.WI）的代理。万得全A 只有 Wind 终端有，
#     中证全指同样是全市场自由流通市值加权，跟万得全A 的日收益相关性 0.999+，
#     区别只在绝对点位（中证全指 4945 vs 万得全A 约 5000 出头）。图上按
#     起点归一化，所以点位差异完全不影响使用。
INDICES = [
    ('sz399006', '399006', '创业板指'),
    ('sh000985', '000985', '万得全A'),
]

# 上交所逐日并发（接口实测 8 并发不报错）
SH_WORKERS = 8
# 深交所一段的天数与并发。45 天是实测的稳定上限；4 并发下 16 段约 5 秒，
# 再高容易被站点判成异常请求（之前 90 天段就是这么整体失败的）。
SZ_SEG_DAYS = 45
SZ_WORKERS = 4
# 价格并发
PX_WORKERS = 6

CONNECT_TIMEOUT = 5.0
READ_TIMEOUT = 20.0
HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
                  '(KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    'Referer': 'https://gu.qq.com/',
}
# 腾讯日线：param=代码,day,,,根数,  —— 注意末尾留空，不带 qfq 才是**不复权**
CLOSE_URL = ('https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get'
             '?param={},day,,,{},')

# 回补的重试与限流
BACKFILL_RETRY_SEC = 1800      # 失败后至少隔 30 分钟再试一次，防失败风暴
PRICE_REFRESH_SEC = 3600       # 收盘价一天只变一次，1 小时内不重复拉

_BF_LOCK = threading.Lock()
_BF_STATE = {'running': False, 'lastTs': 0.0, 'lastMsg': '', 'lastCost': None}


def _log(msg):
    print(f'[flow] {msg}', file=sys.stderr, flush=True)


def _bj_now():
    """北京时间（服务器是 UTC，所有交易时段判断都必须显式换算）"""
    return datetime.now(timezone.utc).astimezone(
        timezone(timedelta(hours=8))).replace(tzinfo=None)


def _price_target():
    """应当已经拿到收盘价的最后一天。

    15:05 之前当天的日线还没走完（腾讯返回的"收盘价"其实是现价），
    拿它去乘份额变动会把当天金额算成一个盘中快照。所以收盘前只认到昨天。
    """
    now = _bj_now()
    today = now.strftime('%Y%m%d')
    closed = now.hour * 60 + now.minute >= 15 * 60 + 5
    return today if closed else _shift(today, -1)


# ------------------------------------------------------------------ 存取

def _load():
    try:
        with open(FLOW_FILE, 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return {'days': {}, 'prices': {}, 'meta': {}}


_SAVE_LOCK = threading.Lock()


def _save(payload):
    with _SAVE_LOCK:
        try:
            tmp = FLOW_FILE + '.tmp'
            with open(tmp, 'w', encoding='utf-8') as f:
                json.dump(payload, f, ensure_ascii=False, separators=(',', ':'))
            os.replace(tmp, FLOW_FILE)
        except Exception as e:
            _log(f'落盘失败: {type(e).__name__}: {e}')


# ------------------------------------------------------------------ 日期

def _workdays(start, end):
    """[start, end] 区间内的工作日（节假日不过滤，接口返回空自然会被跳过）"""
    out = []
    d = datetime.strptime(start, '%Y%m%d')
    e = datetime.strptime(end, '%Y%m%d')
    while d <= e:
        if d.weekday() < 5:
            out.append(d.strftime('%Y%m%d'))
        d += timedelta(days=1)
    return out


def _shift(day, offset):
    try:
        return (datetime.strptime(day, '%Y%m%d') + timedelta(days=offset)).strftime('%Y%m%d')
    except Exception:
        return day


def _segments(start, end, span):
    """把区间切成 span 天一段，返回 [(a, b), ...]（升序）"""
    out = []
    cur = datetime.strptime(end, '%Y%m%d')
    lo = datetime.strptime(start, '%Y%m%d')
    while cur >= lo:
        a = max(lo, cur - timedelta(days=span))
        out.append((a.strftime('%Y%m%d'), cur.strftime('%Y%m%d')))
        cur = a - timedelta(days=1)
    return out


# ------------------------------------------------------------------ 回补

def _backfill_sh(days, meta, sh_codes, start, today):
    """上交所逐日回补。返回新增天数。

    判定「这天补过了」有三档，按日期远近区分，三档都必要：

      · 代码全齐（== 当前池子沪市只数）      → 一定补过，标记；
      · 最近 10 个工作日但不齐                → **每轮都重拉**。
        原来有一处致命的行为：只要当天有任意一只沪市 ETF 就标记 tried。
        如果那次请求只返回了一部分（接口抖动、并发里个别失败），剩余代码
        就永久进不来——而缺了任何一只，build_series 都会把这天判为不完整、
        整天不输出，曲线就停在更早的一天。近期的日期必须允许重试。
      · 历史日期（10 个工作日以前）有任意一只 → 标记。
        不能要求全齐：2024-10 才成立的中证A500ETF 在更早的日期本来就不存在，
        按全量判断会让 700 多天永远补不上、每轮重拉。
    """
    import etf_share_flow as sf
    tried = set(meta.get('shTried') or [])
    recent = _shift(today, -14)      # 14 个自然日 ≈ 10 个工作日
    todo = []
    for d in _workdays(start, today):
        cur = days.get(d) or {}
        have = sum(1 for c in sh_codes if c in cur)
        if have >= len(sh_codes):
            tried.add(d)
            continue
        if d >= recent:
            # 近期不齐就每轮重拉（今天/昨天本来就还没披露完，拉空是常态）
            todo.append(d)
            continue
        if d in tried:
            continue
        if have:
            tried.add(d)
            continue
        todo.append(d)
    if not todo:
        return 0, tried

    t0 = time.time()
    got = sf.fetch_sse_many(todo)
    added = 0
    for d in todo:
        m = got.get(d)
        if m:
            row = days.setdefault(d, {})
            for c in sh_codes:
                if c in m:
                    row[c] = m[c]
            tried.add(d)
            added += 1
        elif d < _shift(today, -14):
            # 早就该披露却拿不到 = 非交易日或该日未披露，标记掉避免每轮重试。
            tried.add(d)
    _log(f'上交所回补 {added}/{len(todo)} 天，耗时 {time.time() - t0:.1f}s')
    return added, tried


def _backfill_sz(days, meta, sz_codes, start, today):
    """深交所分段回补。返回 (新增天数, 已尝试段集合)。"""
    import concurrent.futures as _fut
    import etf_share_flow as sf
    tried = set(meta.get('szTried') or [])
    segs = _segments(start, today, SZ_SEG_DAYS)
    todo = []
    # 最近 3 天内的段每次重拉。
    # 原来"段内任意一天有数据就算拉过"有个致命后果：段是按 today 往前切的，
    # 最新一段里 12-01、12-02 早就有数据，于是整段被判成已补、最新一天
    # （12-03）永远进不来——曲线就永久停在 12-02。深交所一次返回整段，
    # 重拉 45 天只要 3~4 秒，每天多这一次完全可以接受。
    fresh_after = _shift(today, -3)
    for a, b in segs:
        key = f'{a}_{b}'
        if b >= fresh_after:
            todo.append((a, b, key))
            continue
        if key in tried:
            continue
        # 历史段：段内任意一天有任意一只关注深市 ETF，就认为补过。
        # 深交所一次返回全市场全部交易日，命中一段就是整段都有。
        hit = False
        for d in _workdays(a, b):
            row = days.get(d) or {}
            if any(c in row for c in sz_codes):
                hit = True
                break
        if hit:
            tried.add(key)
        else:
            todo.append((a, b, key))
    if not todo:
        return 0, tried

    t0 = time.time()
    added = 0

    def _one(seg):
        a, b, key = seg
        try:
            return seg, sf.fetch_szse_range(a, b) or {}
        except Exception as e:
            _log(f'深交所 {a}~{b} 失败: {type(e).__name__}: {e}')
            return seg, {}

    with _fut.ThreadPoolExecutor(max_workers=SZ_WORKERS) as ex:
        for (a, b, key), got in ex.map(_one, todo):
            if got:
                for d, m in got.items():
                    row = days.setdefault(d, {})
                    had = any(c in row for c in sz_codes)
                    for c in sz_codes:
                        if c in m:
                            row[c] = m[c]
                    if not had:
                        added += 1
                tried.add(key)
                latest = max(got) if got else None
                if latest and (meta.get('szLast') or '') < latest:
                    meta['szLast'] = latest
            elif b < _shift(today, -5):
                tried.add(key)
    if len(tried) > 300:
        tried = set(sorted(tried)[-300:])
    _log(f'深交所回补 {added} 天 / {len(todo)} 段，耗时 {time.time() - t0:.1f}s')
    return added, tried


def _refresh_prices(payload, symbols, force=False):
    """补收盘价序列（腾讯日线 800 根 ≈ 3 年）。同一天只拉一次。"""
    import concurrent.futures as _fut
    import requests
    prices = payload.setdefault('prices', {})
    meta = payload.setdefault('meta', {})
    target = _price_target()
    if not force and meta.get('priceDate') == target:
        return 0

    def _one(s):
        try:
            r = requests.get(CLOSE_URL.format(s, 800), headers=HEADERS,
                             timeout=(CONNECT_TIMEOUT, READ_TIMEOUT))
            r.raise_for_status()
            node = ((r.json() or {}).get('data') or {}).get(s) or {}
            rows = node.get('day') or []
            m = {}
            for row in rows:
                if len(row) < 3:
                    continue
                d = str(row[0]).replace('-', '')
                # 未收盘时腾讯会给一根"当天"的未完成 bar，收盘价字段其实是现价，丢掉
                if d > target:
                    continue
                try:
                    m[d] = float(row[2])   # [日期,开,收,...]
                except (TypeError, ValueError):
                    continue
            return s, m
        except Exception as e:
            _log(f'{s} 收盘价失败: {type(e).__name__}: {e}')
            return s, {}

    n = 0
    with _fut.ThreadPoolExecutor(max_workers=PX_WORKERS) as ex:
        for s, m in ex.map(_one, symbols):
            if m:
                prices.setdefault(s, {}).update(m)
                n += 1
    meta['priceDate'] = target
    meta['priceTs'] = time.time()
    return n


def _refresh_indices(payload, force=False):
    """对照指数的点位序列。一天只拉一次（两个请求，约 0.3 秒）。

    指数没有复权问题，直接取日线收盘点位。端点跟收盘价一致：15:05 之前
    不认当天的未完成 bar，否则盘中看到的"指数"其实是个跳动中的现价。
    """
    import requests
    meta = payload.setdefault('meta', {})
    target = _price_target()
    if not force and meta.get('indexDate') == target:
        return 0
    out = payload.setdefault('indices', {})
    n = 0
    for sym, code, name in INDICES:
        try:
            r = requests.get(CLOSE_URL.format(sym, 800), headers=HEADERS,
                             timeout=(CONNECT_TIMEOUT, READ_TIMEOUT))
            r.raise_for_status()
            node = ((r.json() or {}).get('data') or {}).get(sym) or {}
            rows = node.get('day') or node.get('qfqday') or []
            m = {}
            for row in rows:
                if len(row) < 3:
                    continue
                d = str(row[0]).replace('-', '')
                if d > target:
                    continue
                try:
                    m[d] = float(row[2])
                except (TypeError, ValueError):
                    continue
            if m:
                out[code] = {'name': name, 'series': m}
                n += 1
        except Exception as e:
            _log(f'指数 {code} 失败: {type(e).__name__}: {e}')
    # 只有真拉到才记日期，否则一天内不再重试会一直空着。
    # 必须立刻落盘：get_flow 每次都从文件重新 _load()，只写在内存里
    # 等于每次请求都要重新拉两个接口。
    if n:
        meta['indexDate'] = target
        _save(payload)
    return n


def build_indices(payload):
    """把各指数的 {日期: 点位} 合并成一张按日对齐的表。

    指数之间交易日完全一致，但个别日期可能某一端缺（接口抖动）。
    缺失用前值补，避免前端画线时出现断点。
    """
    idx = payload.get('indices') or {}
    if not idx:
        return None
    dates = sorted({d for v in idx.values() for d in (v.get('series') or {})})
    last = {}
    rows = []
    for d in dates:
        row = {'date': d}
        for code, v in idx.items():
            sm = v.get('series') or {}
            if d in sm:
                last[code] = sm[d]
            if code in last:
                row[code] = last[code]
        rows.append(row)
    return {
        'names': {c: v.get('name') for c, v in idx.items()},
        'series': rows,
    }


def backfill(payload, symbols, start=HISTORY_START):
    """补齐份额与收盘价。返回是否有更新。"""
    days = payload.setdefault('days', {})
    meta = payload.setdefault('meta', {})
    # 一律用北京时间：服务器跑 UTC，早上 8 点前 UTC 还是前一天，
    # 会少补一天、或者把"今天"判成未来。
    today = _bj_now().strftime('%Y%m%d')
    sh_codes = [s[2:] for s in symbols if s.startswith('sh')]
    sz_codes = [s[2:] for s in symbols if s.startswith('sz')]
    changed = 0
    if sh_codes:
        n, tried = _backfill_sh(days, meta, sh_codes, start, today)
        meta['shTried'] = sorted(tried)
        changed += n
    if sz_codes:
        n, tried = _backfill_sz(days, meta, sz_codes, start, today)
        meta['szTried'] = sorted(tried)
        changed += n
    changed += _refresh_prices(payload, symbols)
    changed += _refresh_indices(payload)
    if changed:
        meta['lastBackfillTs'] = time.time()
        meta['lastBackfillDay'] = today
        _save(payload)
    return changed


# ------------------------------------------------------------------ 后台回补

def backfill_state(payload=None):
    """回补进度。除了本进程的内存状态，还要看落盘的 bgAt：

    回补现在跑在独立子进程里（见 _maybe_background_backfill），进度写在文件里，
    否则每次请求重新执行脚本后 _BF_STATE 归零，前端永远看不到「回补中」。
    """
    with _BF_LOCK:
        st = dict(_BF_STATE)
    if not st.get('running'):
        try:
            meta = (payload or _load()).get('meta') or {}
            if time.time() - (meta.get('bgAt') or 0) < 20:
                st['running'] = True
                st['lastMsg'] = '回补中'
        except Exception:
            pass
    return st


def _spawn_backfill():
    """起一个独立进程去补历史。

    为什么不用本进程的线程：线上走常驻 worker 池，一次脚本执行的进程存活
    时间并不可控（实测有大量 worker 存活 0.5 秒就被回收），后台线程经常
    补到一半随进程消失，缺口就永远补不上——资金曲线停在两天前就是这么来的。
    子进程脱离 worker 生命周期，2~3 秒跑完，成本可以忽略。
    """
    import subprocess
    try:
        # 日志必须写文件，不能继承 worker 的 stderr 管道：worker 被回收时
        # 管道关闭，子进程再写就是 SIGPIPE，回补会中断在一个随机位置。
        logf = open(os.path.join(DATA_DIR, 'flow_backfill.log'), 'a', encoding='utf-8')
        subprocess.Popen(
            [sys.executable, os.path.abspath(__file__), '--bg-once'],
            cwd=os.path.dirname(os.path.abspath(__file__)),
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=logf, start_new_session=True,
        )
        logf.close()
        return True
    except Exception as e:
        _log(f'子进程回补启动失败，回退线程: {type(e).__name__}: {e}')
        return False


def _maybe_background_backfill(symbols):
    """历史有缺口时异步补，本次请求立即返回（不阻塞盘中监控）。"""
    payload = _load()
    days = payload.get('days') or {}
    meta = payload.get('meta') or {}
    today = _bj_now().strftime('%Y%m%d')
    # 缺口判断：总天数、最新份额日、收盘价序列三者任一落后就该补。
    # 最新份额日要求等于今天（工作日内），不能放宽成"落后 3 天"——
    # 份额是每天披露的，放宽成 3 天会让曲线在周一、周二一直停在周五，
    # 直到周三才补。允许重试的代价只是每 30 分钟一个上交所请求。
    stale_share = (not days) or (max(days) < today and _bj_now().weekday() < 5)
    # 最近一天「只有沪市、缺深市」也算缺口：当晚 22 点沪市已落盘、深市还没到，
    # 只看 max(days) 会认为今天已经补过了，深市那份到了也不会再拉。
    gap = recent_gap(days, symbols)
    need = (len(days) < 200) or stale_share or bool(gap) \
        or (meta.get('priceDate') != _price_target())
    if not need:
        return False
    with _BF_LOCK:
        if _BF_STATE['running']:
            return True
        # 等深市那份数据时不能用 30 分钟节流：沪市 20 点前后落盘、深市要到
        # 深夜，中间这段时间每半小时才试一次，22 点打开页面会一直看到昨天的数。
        # 有 gap 就 5 分钟一试探，成本是每 5 分钟一个区间请求（约 3 秒）。
        retry = 300 if gap else BACKFILL_RETRY_SEC
        if time.time() - _BF_STATE['lastTs'] < retry:
            return False
        _BF_STATE['running'] = True
        _BF_STATE['lastTs'] = time.time()
        _BF_STATE['lastMsg'] = '回补中'

    if _spawn_backfill():
        return True

    def _run():
        t0 = time.time()
        msg = ''
        try:
            p = _load()
            n = backfill(p, symbols)
            msg = f'新增 {n} 天'
            _log(f'后台回补完成：{msg}，耗时 {time.time() - t0:.1f}s')
        except Exception as e:
            msg = f'失败 {type(e).__name__}: {e}'
            _log(f'后台回补{msg}')
        finally:
            with _BF_LOCK:
                _BF_STATE['running'] = False
                _BF_STATE['lastMsg'] = msg
                _BF_STATE['lastCost'] = round(time.time() - t0, 1)

    threading.Thread(target=_run, name='flow-backfill', daemon=True).start()
    return True


# ------------------------------------------------------------------ 计算

def build_series(payload, symbols):
    """逐日合计净申购。返回 [{date, net, cum, cover}, ...]（元）。

    三条例行规则，都是踩过的坑：
    1) prev 记 (日期, 份额)，只有「前一个有数据的日期正好是上一个交易日」才计入
       变动，否则跳过——中间缺一天时跨日相减会把两天的量算成一天。
    2) 每只 ETF 的首个份额日不计入（prev 为 None 自然跳过）：新发 ETF 成立首日
       有一笔募集规模的份额跳变，中证A500ETF 2024-10 首发就几百亿，不是国家队。
    3) 当日有已出现过的代码缺份额时（沪市当晚就有、深市要更晚，这中间 days[T]
       里只有 10 只沪市），该日判为不完整、不输出。否则最右端会多出一根"只有沪市"
       的半根柱子，看起来像当天申购量突然腰斩。深市那份到了之后下一次刷新会自动补上。
    """
    days = payload.get('days') or {}
    prices = payload.get('prices') or {}
    ds = sorted(days)
    prev = {}
    miss = {}
    out = []
    cum = 0.0
    for i, d in enumerate(ds):
        prev_day = ds[i - 1] if i else None
        row = days[d] or {}
        present = {s[2:] for s in symbols if row.get(s[2:])}
        # 期望集合只算「已经露过面、且没有连续 10 天失踪」的代码：
        # 2024-10 才成立的 A500 在更早的日期本来就不该出现；真退市的也会在
        # 10 个交易日后自动退出期望集合，不至于让后面的日子全部判成不完整。
        expect = {c for c in prev if miss.get(c, 0) < 10}
        complete = (not expect) or (len(present & expect) >= len(expect))

        net = 0.0
        cover = 0
        for s in symbols:
            code = s[2:]
            sh = row.get(code)
            if sh is None:
                if code in prev:
                    miss[code] = miss.get(code, 0) + 1
                continue
            miss[code] = 0
            p = prev.get(code)
            if p and p[0] == prev_day and p[1] > 0:
                px = (prices.get(s) or {}).get(d)
                if px:
                    net += (sh - p[1]) * px
                    cover += 1
            prev[code] = (d, sh)
        if complete and cover:
            cum += net
            out.append({'date': d, 'net': round(net, 0), 'cum': round(cum, 0),
                        'cover': cover})
    return out


def summarize(series):
    """阈值统计：今天算不算干活、最近一次是什么时候、近 20 日几次。"""
    if not series:
        return {'days': 0, 'activeDays': 0, 'activeRate': None,
                'buyDays': 0, 'sellDays': 0,
                'streak': 0, 'streakDir': None, 'lastActive': None, 'lastActiveDir': None,
                'active20': 0, 'todayNet': None, 'todayActive': False, 'todayDir': None,
                'cum': None, 'maxNet': None, 'maxDay': None,
                'minNet': None, 'minDay': None}
    last = series[-1]
    # 双向：买入（净申购）和卖出（净赎回）都算国家队的一次操作
    act = [p for p in series if abs(p['net']) >= FLOW_ALERT]
    buys = [p for p in series if p['net'] >= FLOW_ALERT]
    sells = [p for p in series if p['net'] <= -FLOW_ALERT]
    streak = 0
    for p in reversed(series):
        if abs(p['net']) >= FLOW_ALERT:
            streak += 1
        else:
            break
    top = max(series, key=lambda p: p['net'])
    # 最近一次操作的方向，前端直接显示「买入/卖出」而不是让人自己看正负
    last_act = act[-1] if act else None
    return {
        'days': len(series),
        'activeDays': len(act),
        'activeRate': round(len(act) / len(series), 3),
        'buyDays': len(buys),
        'sellDays': len(sells),
        'streak': streak,
        'streakDir': ('buy' if last['net'] > 0 else 'sell') if streak else None,
        'lastActive': last_act['date'] if last_act else None,
        'lastActiveDir': ('buy' if last_act['net'] > 0 else 'sell') if last_act else None,
        'active20': sum(1 for p in series[-20:] if abs(p['net']) >= FLOW_ALERT),
        'todayNet': last['net'],
        'todayActive': abs(last['net']) >= FLOW_ALERT,
        'todayDir': ('buy' if last['net'] > 0 else 'sell') if abs(last['net']) >= FLOW_ALERT else None,
        'cum': last['cum'],
        'maxNet': top['net'],
        'maxDay': top['date'],
        # 卖出方向的极值，跟 maxNet 一起看才知道搬仓的上下限
        'minNet': min(series, key=lambda p: p['net'])['net'],
        'minDay': min(series, key=lambda p: p['net'])['date'],
    }


def recent_gap(days, symbols, n=2):
    """最近 n 个有数据的交易日里，连着「只有一市」的第一天。

    沪深披露时点不同：上交所 T 日盘后（20 点前后）就有，深交所晚一些，
    通常当晚深夜才齐。这中间的几个小时里 days[今天] 只有 10 只沪市代码，
    build_series 判定不完整会跳过这一天——既要用它做「待披露」提示，
    也要用它当作「该再补一次」的信号，否则深市那份当晚到了也进不来：
    max(days) 已经是今天，`stale_share` 判不出缺口。
    """
    sh_codes = {s[2:] for s in symbols if s.startswith('sh')}
    sz_codes = {s[2:] for s in symbols if s.startswith('sz')}
    if not (sh_codes and sz_codes):
        return None
    for d in sorted(days, reverse=True)[:n]:
        row = days.get(d) or {}
        has_sh = any(c in row for c in sh_codes)
        has_sz = any(c in row for c in sz_codes)
        if has_sh != has_sz:
            return d
    return None


def pending_day(payload, symbols):
    """曲线停更的原因：最近一天只有沪市、缺深市时返回那一天。"""
    return recent_gap(payload.get('days') or {}, symbols)


def get_flow(symbols, allow_backfill=False, with_series=True):
    """给接口用：返回曲线 + 阈值统计。"""
    payload = _load()
    # 指数一天只拉一次，放在这里保证首次访问就有数据（不必等回补触发）
    _refresh_indices(payload)
    if allow_backfill:
        backfill(payload, symbols)
    else:
        _maybe_background_backfill(symbols)
    series = build_series(payload, symbols)
    stats = summarize(series)
    days = payload.get('days') or {}
    meta = payload.get('meta') or {}
    return {
        'series': series if with_series else [],
        'threshold': FLOW_ALERT,
        'stats': stats,
        'asOf': series[-1]['date'] if series else None,
        'coverage': {
            'first': min(days) if days else None,
            'last': max(days) if days else None,
            'days': len(days),
            'symbols': len(symbols),
        },
        'backfill': backfill_state(payload),
        # 有沪市、缺深市的最近日期（通常就是"今天"或"昨天"），前端提示用
        'pending': pending_day(payload, symbols),
        # 对照指数（创业板指 / 万得全A），前端可选叠加在累计曲线上
        'indices': build_indices(payload),
        'updatedAt': meta.get('lastBackfillDay'),
    }


# ------------------------------------------------------------------ CLI

def _watch_symbols():
    try:
        import monitor_national_team as mnt
        out = []
        for grp in mnt.WATCH_GROUPS:
            for s, _n in grp['etfs']:
                if s not in out:
                    out.append(s)
        return out
    except Exception:
        return ['sh510300', 'sz159919', 'sh510310', 'sh510330', 'sz159338',
                'sz159352', 'sz159361', 'sh512050', 'sh512100', 'sz159845',
                'sh560010', 'sh588000', 'sh588080', 'sz159915', 'sz159949',
                'sz159952', 'sh510500', 'sh510050']


if __name__ == '__main__':
    syms = _watch_symbols()
    if '--bg-once' in sys.argv:
        # 独立回补进程（由 _spawn_backfill 拉起）。加文件锁：多个请求同时
        # 触发时只会有一个真正去拉，其余立刻退出。
        import fcntl
        _lock = open(os.path.join(DATA_DIR, '.flow_backfill.lock'), 'w')
        try:
            fcntl.flock(_lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except (BlockingIOError, OSError):
            sys.exit(0)
        try:
            p = _load()
            # 先把「正在回补」写下去：前端据此显示提示并在几秒后静默刷新
            p.setdefault('meta', {})['bgAt'] = time.time()
            _save(p)
            t0 = time.time()
            n = backfill(p, syms)
            _log(f'子进程回补完成：新增 {n} 天，耗时 {time.time() - t0:.1f}s')
        except Exception as e:
            _log(f'子进程回补失败: {type(e).__name__}: {e}')
        sys.exit(0)

    if '--stats' in sys.argv or '--backfill' in sys.argv:
        t0 = time.time()
        p = _load()
        n = backfill(p, syms)
        s = build_series(p, syms)
        st = summarize(s)
        print(json.dumps({'symbols': len(syms), 'added': n,
                          'costSec': round(time.time() - t0, 1),
                          'coverage': {'first': min(p['days']) if p['days'] else None,
                                       'last': max(p['days']) if p['days'] else None,
                                       'days': len(p['days'])},
                          'stats': st}, ensure_ascii=False, indent=2))
        if '--stats' in sys.argv and s:
            nets = sorted(x['net'] / 1e8 for x in s)
            import statistics
            def q(f):
                return nets[min(len(nets) - 1, int(len(nets) * f))]
            print(f'日净申购(亿) 分位: p10={q(.1):.1f} p25={q(.25):.1f} '
                  f'p50={q(.5):.1f} p75={q(.75):.1f} p90={q(.9):.1f} '
                  f'p95={q(.95):.1f} p99={q(.99):.1f} max={nets[-1]:.1f}')
            print('超过阈值的交易日（前 15）:')
            for x in sorted(s, key=lambda y: -y['net'])[:15]:
                print(f"  {x['date']}  {x['net']/1e8:+8.1f} 亿  cover={x['cover']}")
    else:
        print(json.dumps(get_flow(syms, allow_backfill=True), ensure_ascii=False)[:2000])
