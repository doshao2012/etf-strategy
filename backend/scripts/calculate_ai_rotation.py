#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AI轮动策略（三版本：稳健版 / 均衡版 / 激进版 · 含第0层牛市外卡与三态深熊切20日）
================================================================================
- 第0层（牛市外卡 · 极简克制版 · 只加入不替换）：默认纯双创核心池；每月首个交易日判定，
  仅当沪深300站上 MA60 & MA120（明确牛市），且全市场 5 大非双创宽基（上证50/沪深300/
  中证500/中证1000/中证2000）中最强者近 60 日涨幅 ≥ 6% 且领先最强双创 ≥ 10% 时，将该
  领头宽基临时加入第一层与双创同场竞争（保留双创，同时激活其动态行业子池）。
- 三态牛熊主周期（全员统一尺子）：明确牛市与震荡/结构市第一层全员统一使用 25 日主趋势窗口；
  仅当沪深300(510300)与创业板(159915)同时跌破 MA60 & MA120 进入「全面深熊」时，第一层
  全部标的统一切换为 20 日灵敏窗口（严禁混用不同周期打分）。
- 稳健版（宽基）：核心宽基轮动（25/20日趋势 + R²≥0.10 + 15日防阴跌 + zscore防暴跌
  + 28%控波 + 双创半仓分仓 + 十年国债/银华日利双阶防御）
- 均衡版（行业控波）：双层 v5.1 全市场自动发现纯行业（40日选强 + 行业40日 R²≥0.15 过滤脉冲杂波、
  不二次降仓、纯Top-1、第一层 R²≥0.10 与 28% 波动率控波）
- 激进版（满血行业）：双层 v5.1 全市场自动发现纯行业（40日选强 + 行业40日 R²≥0.15 过滤脉冲杂波、
  不二次降仓、纯Top-1、第一层 R²≥0.10、关闭波动率上限全仓进攻）

数据口径：
  1. 全市场 ETF 清单：新浪实时场内 ETF 榜单（按成交额降序，日缓存 + 内置全行业种子池兜底）
  2. 历史前复权日线：腾讯 fqkline 分段拉取（2019-06 至今，落盘 DATA_DIR 持久卷，日常仅增量更新）
  3. 盘中实时行情：腾讯批量接口 qt.gtimg.cn（每次请求实时拉取，不缓存信号）
  4. 历史回测：截至上一交易日收盘，按日收盘前复权价近似 14:20 交易点，按天落盘缓存
  5. 实时推荐：将此刻最新实时价作为今日交易点重算三版本目标仓位，与昨日确认持仓做 Diff 给出操作建议
"""
import json
import math
import os
import re
import sys
import time
import types
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd
import requests

# ==================== 路径与持久化缓存配置 ====================
DATA_DIR = os.environ.get("ETF_DATA_DIR") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
)
UNIVERSE_CACHE_FILE = os.path.join(DATA_DIR, "ai_rotation_universe_cache.json")
KLINE_CACHE_FILE = os.path.join(DATA_DIR, "ai_rotation_kline_cache.json")
KLINE_TAIL_CACHE_FILE = os.path.join(DATA_DIR, "ai_rotation_tail_cache.json")
BACKTEST_CACHE_FILE = os.path.join(DATA_DIR, "ai_rotation_backtest_cache.json")
TAIL_KEEP_DAYS = 160
KLINE_START_YEAR = 2016
BT_SCHEMA = 11


def bj_now():
    """当前北京时间（naive datetime），避免 Docker UTC 容器时区错 8 小时。"""
    return datetime.now(timezone.utc).astimezone(
        timezone(timedelta(hours=8))
    ).replace(tzinfo=None)


def _safe_round(val, digits=3, default=None):
    if val is None:
        return default
    try:
        fv = float(val)
        if math.isfinite(fv):
            return round(fv, digits)
    except Exception:
        pass
    return default


def _sanitize_json(obj):
    """递归将 NaN/Inf 转为 None，防止 json.dumps 产出非法 JSON 导致前端崩溃。"""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, np.floating):
        fv = float(obj)
        return fv if math.isfinite(fv) else None
    if isinstance(obj, np.integer):
        return int(obj)
    if isinstance(obj, dict):
        return {k: _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_sanitize_json(v) for v in obj]
    return obj


def _daily_limit_for(code, name):
    """返回该 ETF 的 A 股单日涨跌停幅度（科创/创业/双创 20%，其余 10%）。"""
    if code.startswith(("588", "589")):
        return 0.20
    for kw in ("创业", "双创", "科创"):
        if kw in (name or ""):
            return 0.20
    return 0.10


def _sanitize_qfq_rows(code, name, rows):
    """清洗腾讯等差前复权 K 线：过滤 <=0 价格，并对非核心行业 ETF 屏蔽严重失真的早期分红扣除段。"""
    clean = [r for r in rows if len(r) >= 3 and float(r[1]) > 0]
    if not clean:
        return clean
    if code in CORE_CODES or code in WILDCARD_CODES or code in (BOND_CODE, CASH_CODE, HS300_CODE):
        return clean
    # 严重等差前复权畸变阈值 = 涨跌停上限 × 1.25（主板 >12.5%、双创 >25%）
    severe_lim = _daily_limit_for(code, name) * 1.25
    bad_idx = -1
    for i in range(1, len(clean)):
        p0 = float(clean[i - 1][1])
        p1 = float(clean[i][1])
        if p0 > 0 and abs(p1 / p0 - 1.0) > severe_lim:
            bad_idx = i
    if bad_idx >= 0:
        return clean[bad_idx + 1:]
    return clean

# 常驻 worker 进程内轻量内存缓存（仅缓存当天已落盘的历史静态数据；实时价每次现拉绝不缓存）
_MEM_MOD = sys.modules.setdefault(
    "_ai_rotation_mem_cache_mod", types.ModuleType("_ai_rotation_mem_cache_mod")
)
_MEM = _MEM_MOD.__dict__


def _get_http_session():
    sess = _MEM.get("http_session")
    if sess is None:
        sess = requests.Session()
        adapter = requests.adapters.HTTPAdapter(pool_connections=16, pool_maxsize=32)
        sess.mount("http://", adapter)
        sess.mount("https://", adapter)
        _MEM["http_session"] = sess
    return sess

# ==================== 核心资产与锚点 ====================
CORE_POOL = [
    {"code": "159915", "market": "sz", "name": "创业板ETF"},
    {"code": "588000", "market": "sh", "name": "科创50ETF"},
    {"code": "588220", "market": "sh", "name": "科创100ETF"},
    {"code": "518880", "market": "sh", "name": "黄金ETF"},
    {"code": "513100", "market": "sh", "name": "纳指ETF"},
    {"code": "511260", "market": "sh", "name": "十年国债ETF"},
]
CORE_CODES = [x["code"] for x in CORE_POOL]
BOND_CODE = "511260"
CASH_CODE = "511880"
HS300_CODE = "510300"
CY_CODE = "159915"
A_GROWTH_SET = {"159915", "588000", "588220"}

EXTRA_ANCHORS = [
    {"code": "511880", "market": "sh", "name": "银华日利"},
    {"code": "510300", "market": "sh", "name": "沪深300ETF"},
]

# 第0层：全市场 5 大非双创宽基外卡候选池（零手选，极简克制版：60日动量 + 月频评估 + 只加入不替换）
WILDCARD_CANDIDATES = [
    {"code": "510050", "market": "sh", "name": "上证50ETF"},
    {"code": "510300", "market": "sh", "name": "沪深300ETF"},
    {"code": "510500", "market": "sh", "name": "中证500ETF"},
    {"code": "512100", "market": "sh", "name": "中证1000ETF"},
    {"code": "563300", "market": "sh", "name": "中证2000ETF"},
]
WILDCARD_CODES = [x["code"] for x in WILDCARD_CANDIDATES]
GROWTH_BROAD_CODES = ["159915", "588000", "588220"]
WILDCARD_LOOKBACK = 60          # 60日动量窗口（极简克制版）
WILDCARD_MIN_RET = 0.06         # 自身 60 日涨幅门槛 >= 6%
WILDCARD_MARGIN = 0.10          # 领先最强双创 >= 10%
WILDCARD_BULL_MA_SHORT = 60     # 全市场牛市门控短均线: 沪深300 > MA60
WILDCARD_BULL_MA_LONG = 120     # 全市场牛市门控长均线: 沪深300 > MA120
WILDCARD_HETERO_CORR = 0.80     # 外卡子池归属排他阈值: 与异质宽基相关性 <0.80 时需严格更贴近自身

# 内置高覆盖行业种子池（兼顾 2020-2026 历史连续性与新浪榜单临时不可用兜底；不硬绑定板块，仍由 120 日相关性动态归属）
SEED_INDUSTRY_ETFS = [
    # 科技 / 半导体 / AI / 通信 / 软件 / 机器人 / 卫星
    ("515880", "sh", "通信ETF"),
    ("515070", "sh", "人工智能ETF"),
    ("159819", "sz", "人工智能ETF易方达"),
    ("159363", "sz", "创业板人工智能ETF"),
    ("512480", "sh", "半导体ETF"),
    ("159995", "sz", "芯片ETF"),
    ("588200", "sh", "科创芯片ETF"),
    ("159516", "sz", "半导体设备ETF"),
    ("588170", "sh", "科创半导体ETF"),
    ("588790", "sh", "科创AIETF"),
    ("588100", "sh", "科创信息ETF"),
    ("515050", "sh", "5GETF"),
    ("515000", "sh", "科技ETF"),
    ("159732", "sz", "消费电子ETF"),
    ("512720", "sh", "计算机ETF"),
    ("159852", "sz", "软件ETF"),
    ("516510", "sh", "云计算ETF"),
    ("159851", "sz", "金融科技ETF"),
    ("515400", "sh", "大数据ETF"),
    ("562500", "sh", "机器人ETF"),
    ("159530", "sz", "机器人ETF易方达"),
    ("159667", "sz", "工业母机ETF"),
    ("159206", "sz", "卫星ETF"),
    ("159227", "sz", "航空航天ETF"),
    ("512660", "sh", "军工ETF"),
    ("512710", "sh", "军工龙头ETF"),
    ("159869", "sz", "游戏ETF"),
    ("512980", "sh", "传媒ETF"),
    # 新能源 / 电池 / 光伏 / 电网
    ("515030", "sh", "新能源车ETF"),
    ("159755", "sz", "电池ETF"),
    ("159566", "sz", "储能电池ETF"),
    ("515790", "sh", "光伏ETF"),
    ("516160", "sh", "新能源ETF"),
    ("159326", "sz", "电网设备ETF"),
    ("159387", "sz", "创业板新能源ETF"),
    ("516110", "sh", "汽车ETF"),
    ("515250", "sh", "智能汽车ETF"),
    ("516150", "sh", "稀土ETF"),
    # 医药 / 医疗 / 创新药
    ("512170", "sh", "医疗ETF"),
    ("512010", "sh", "医药ETF"),
    ("512290", "sh", "生物医药ETF"),
    ("159992", "sz", "创新药ETF"),
    ("588860", "sh", "科创医药ETF"),
    ("589720", "sh", "科创新药ETF"),
    # 周期 / 金融 / 消费（用于反后视镜客观竞争，由 beat_hs300 + 相关性动态过滤）
    ("512880", "sh", "证券ETF"),
    ("512000", "sh", "券商ETF"),
    ("512800", "sh", "银行ETF"),
    ("512400", "sh", "有色ETF"),
    ("562800", "sh", "稀有金属ETF"),
    ("512690", "sh", "酒ETF"),
    ("159928", "sz", "消费ETF"),
    ("512200", "sh", "地产ETF"),
    ("516020", "sh", "化工ETF"),
]

# ==================== v5.1 客观过滤规则（与聚宽实机日志校验一致） ====================
NON_A_EQUITY_KEYWORDS = (
    "债", "货币", "添益", "日利", "快线", "理财", "现金", "短融", "政金", "国开",
    "城投", "存单", "保证金", "黄金", "上海金", "白银", "豆粕", "原油", "商品",
    "能源化工", "有色期货", "纳指", "纳斯达克", "标普", "道琼斯", "美国", "美股",
    "中美", "中韩", "韩国", "日经", "日本", "德国", "法国", "欧洲", "英国", "沙特",
    "印度", "越南", "巴西", "东南亚", "亚太", "全球", "跨境", "海外", "港", "恒生",
    "恒指", "恒科", "HK", "H股", "中概", "教育",
)

BROAD_STYLE_KEYWORDS = (
    "500", "1000", "2000", "300", "上证50", "上证180", "上证指数", "上证综指",
    "深证100", "深证50", "深证成指", "深100", "中小100", "中证A50", "中证A100",
    "中证800", "MSCI", "双创", "科创创业ETF", "科创创业50", "科创50", "科创板",
    "科创100", "科创200", "科创综", "科综", "上证科创", "科创ETF", "科创指",
    "科创增强", "创业板50", "创50", "创业板ETF", "创业板成长", "创业板价值",
    "创业板200", "创业200", "成长ETF", "价值ETF", "红利", "低波", "央企", "国企", "ESG",
)

# ==================== 三个策略版本精确参数定义（稳健排第一） ====================
VERSIONS = [
    {
        "key": "conservative",
        "name": "稳健版",
        "subtitle": "纯宽基底仓 · 控波分仓",
        "badge": "宽基",
        "tagline": "纯核心宽基轮动（R²≥0.10 + 28%控波 + 双创半仓减震），追求极低回撤与低换手",
        "enable_board_proxy": False,
        "proxy_lookback": 40,
        "proxy_r2_floor": None,
        "re_cap_exec_vol": False,
        "enable_dual_growth_split": True,
        "r2_floor": 0.10,
        "vol_target": 0.28,
        "params_doc": [
            {"label": "第0层·牛市外卡", "value": "60日·月频·只加不替", "meaning": "沪深300站上MA60/MA120且非双创宽基60日≥6%并领先双创≥10%时，月初临时加入第一层同场竞争"},
            {"label": "执行标的", "value": "核心宽基", "meaning": "默认在创业板/科创50/科创100/黄金/纳指/十年国债内轮动（外卡激活时增至7只），不做行业映射"},
            {"label": "主趋势周期与 R²", "value": "25/20日 · R²≥0.10", "meaning": "牛市与震荡市全员统一用 25 日；沪深300与创业板双破 MA60 & MA120 全面深熊时全员统一切 20 日，R²≥0.10 兼顾 V 型反转起爆与防杂波"},
            {"label": "目标波动上限", "value": "28%", "meaning": "超过 28% 年化波动自动缩仓，余钱流入十年国债/银华日利"},
            {"label": "双创分仓", "value": "开启", "meaning": "双创霸榜前二时各拿半仓独立控波，分散单一板块急跌冲击"},
            {"label": "防暴跌/防阴跌", "value": "zscore + 15日>0", "meaning": "近3日跌幅超 2.2×日波(3%~5%) 剔除，且要求 15 日斜率>0"},
        ],
    },
    {
        "key": "balanced",
        "name": "均衡版",
        "subtitle": "全市场行业 · 控波精选",
        "badge": "行业控波",
        "tagline": "宽基雷达控波（R²≥0.10 / 28%控波）+ 双创命中时 40 日全市场（行业 R²≥0.15）自动切最强纯行业龙头",
        "enable_board_proxy": True,
        "proxy_lookback": 40,
        "proxy_r2_floor": 0.15,
        "re_cap_exec_vol": False,
        "enable_dual_growth_split": False,
        "r2_floor": 0.10,
        "vol_target": 0.28,
        "params_doc": [
            {"label": "第0层·牛市外卡", "value": "60日·月频·只加不替", "meaning": "沪深300站上MA60/MA120且非双创宽基60日≥6%并领先双创≥10%时，月初临时加入第一层并开放对应行业子池"},
            {"label": "执行标的", "value": "全市场行业 (40日·R²≥0.15)", "meaning": "双创或外卡触发时按 120 日相关性≥0.55 自动发现该板块纯行业，经 40 日 R²≥0.15 剔除横盘脉冲杂波后选 Top-1"},
            {"label": "主趋势周期与 R²", "value": "25/20日 · R²≥0.10", "meaning": "牛市与震荡市全员统一用 25 日；沪深300与创业板双破 MA60 & MA120 全面深熊时全员统一切 20 日，R²≥0.10 兼顾反转起爆与防杂波"},
            {"label": "目标波动上限", "value": "28% (不二次降仓)", "meaning": "第一层宽基按 28% 控波，换入行业后沿用宽基仓位吃行业弹性"},
            {"label": "持仓集中度", "value": "纯 Top-1", "meaning": "关闭双创分仓，集中火力押注当下最强单一主线"},
            {"label": "防御水库", "value": "十年国债 / 银华日利", "meaning": "控波余钱及空仓期自动切入站上 MA20 的国债或货基"},
        ],
    },
    {
        "key": "aggressive",
        "name": "激进版",
        "subtitle": "全市场行业 · 满血进攻",
        "badge": "满血行业",
        "tagline": "第一层 R²≥0.10 满仓不控波 + 第二层 40 日行业 R²≥0.15 剔除脉冲杂波，单押全市场最强主线龙头",
        "enable_board_proxy": True,
        "proxy_lookback": 40,
        "proxy_r2_floor": 0.15,
        "re_cap_exec_vol": False,
        "enable_dual_growth_split": False,
        "r2_floor": 0.10,
        "vol_target": None,
        "params_doc": [
            {"label": "第0层·牛市外卡", "value": "60日·月频·只加不替", "meaning": "沪深300站上MA60/MA120且非双创宽基60日≥6%并领先双创≥10%时，月初临时加入第一层并开放对应行业子池"},
            {"label": "执行标的", "value": "全市场行业 (40日·R²≥0.15)", "meaning": "双创或外卡触发时自动从全市场发现该板块纯行业，经 40 日 R²≥0.15 过滤脉冲假龙头后按风险调整动量选 Top-1"},
            {"label": "主趋势周期与 R²", "value": "25/20日 · R²≥0.10", "meaning": "牛市与震荡市全员统一用 25 日；沪深300与创业板双破 MA60 & MA120 全面深熊时全员统一切 20 日，R²≥0.10 更早捕捉反转"},
            {"label": "目标波动上限", "value": "不限 (满仓)", "meaning": "关闭 28% 控波上限，只要信号合格直接 100% 满仓吃满主升浪"},
            {"label": "持仓集中度", "value": "纯 Top-1", "meaning": "关闭双创分仓，单押排名第一的强势主线行业"},
            {"label": "短线防雷", "value": "zscore + 15日>0", "meaning": "保留宽基 15 日防阴跌、单日防暴跌、行业近 3 日 <-5% 熔断与行业 40 日 R²≥0.15 杂波底线"},
        ],
    },
]

# 共享算法常数
LOOKBACK_DAYS = 25
BEAR_LOOKBACK_DAYS = 20
BEAR_MA_SHORT = 60
BEAR_MA_LONG = 120
SHORT_LOOKBACK = 15
VOL_POWER = 0.50
MIN_SCORE_THRESHOLD = 0.0
MAX_SCORE_THRESHOLD = 5.0
LOSS_ZSCORE_K = 2.2
LOSS_ZSCORE_FLOOR = 0.030
LOSS_ZSCORE_CAP = 0.050
REBAL_TOL = 0.10
PROXY_LOSS_1D = 0.95
PROXY_R2_FLOOR = 0.15
AUTO_CORR_WINDOW = 120
AUTO_CORR_MIN_PERIODS = 60
AUTO_CORR_FLOOR = 0.55
AUTO_BROAD_CLONE_CORR = 0.985
AUTO_TWIN_CORR = 0.93
AUTO_MIN_DAILY_MONEY_WAN = 5000.0  # 5000万元（单位：万元）
PROXY_MIN_DAILY_MONEY_WAN = 3000.0  # 3000万元
BACKTEST_START_DATE = "2017-01-03"


def _log(msg):
    print(f"[AI轮动] {msg}", file=sys.stderr, flush=True)


def _atomic_write_json(path, obj):
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = f"{path}.tmp.{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False)
        os.replace(tmp, path)
    except Exception as e:
        _log(f"写缓存失败 {os.path.basename(path)}: {e}")


def _read_json(path):
    try:
        if os.path.exists(path):
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
    except Exception as e:
        _log(f"读缓存失败 {os.path.basename(path)}: {e}")
    return {}


def _is_excluded_industry(code, name):
    """客观判断一只 ETF 是否应被排除出 A 股纯行业候选池（不挑行业，只去跨境/非股/大盘宽基）。"""
    if code in (BOND_CODE, CASH_CODE, HS300_CODE) or code in CORE_CODES:
        return True
    if not (code.startswith("51") or code.startswith("56") or code.startswith("58") or code.startswith("159")):
        return True
    if code.startswith("513"):
        return True
    for kw in NON_A_EQUITY_KEYWORDS:
        if kw in name:
            return True
    for kw in BROAD_STYLE_KEYWORDS:
        if kw in name:
            return True
    return False


# ==================== 1. 全市场 ETF 列表发现（新浪榜单 + 种子池融合） ====================

def fetch_sina_etf_universe(max_pages=5, page_size=80, max_industry=85):
    """从新浪场内 ETF 实时榜单按成交额降序获取高流动性 A 股纯行业 ETF，按天缓存。"""
    today = bj_now().strftime("%Y-%m-%d")
    mem_uni = _MEM.get("universe")
    if mem_uni and mem_uni[0] == today:
        return mem_uni[1], mem_uni[2]

    cached = _read_json(UNIVERSE_CACHE_FILE)
    if cached.get("date") == today and isinstance(cached.get("items"), list) and len(cached["items"]) >= 30:
        res = (cached["items"], cached.get("source", "新浪全市场榜单(缓存)"))
        _MEM["universe"] = (today, res[0], res[1])
        return res

    found = {}
    headers = {"User-Agent": "Mozilla/5.0", "Referer": "https://finance.sina.com.cn"}
    sina_ok = False
    for page in range(1, max_pages + 1):
        try:
            url = (
                "http://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/"
                f"Market_Center.getHQNodeDataSimple?page={page}&num={page_size}&sort=amount&asc=0&node=etf_hq_fund"
            )
            r = requests.get(url, headers=headers, timeout=6)
            if r.status_code != 200:
                break
            rows = r.json()
            if not isinstance(rows, list) or not rows:
                break
            sina_ok = True
            for it in rows:
                sym = str(it.get("symbol") or "")
                code = str(it.get("code") or sym[2:])
                market = sym[:2] if len(sym) >= 8 else ("sz" if code.startswith("15") else "sh")
                name = str(it.get("name") or code).strip()
                amt = float(it.get("amount") or 0.0)
                if _is_excluded_industry(code, name):
                    continue
                if amt < 2.0e7 and len(found) >= 50:
                    continue
                if code not in found or amt > found[code]["amount"]:
                    found[code] = {"code": code, "market": market, "name": name, "amount": amt}
        except Exception as e:
            _log(f"新浪 ETF 榜单第 {page} 页失败: {e}")
            break

    # 取成交额排前 max_industry 只实时活跃行业 ETF
    ranked = sorted(found.values(), key=lambda x: -x["amount"])[:max_industry]
    merged = {x["code"]: {"code": x["code"], "market": x["market"], "name": x["name"]} for x in ranked}

    # 合并内置全行业种子池（补全早年历史连续性 & 兜底）
    for code, market, name in SEED_INDUSTRY_ETFS:
        if code not in merged:
            merged[code] = {"code": code, "market": market, "name": name}

    items = list(merged.values())
    source = f"新浪全市场榜单({len(ranked)}只活跃)+种子池" if sina_ok else "内置高覆盖行业池(新浪暂不可用)"
    if sina_ok:
        _atomic_write_json(UNIVERSE_CACHE_FILE, {"date": today, "source": source, "items": items})
        _MEM["universe"] = (today, items, source)
    elif cached.get("items"):
        res = (cached["items"], f"新浪全市场榜单({cached.get('date')}缓存)")
        _MEM["universe"] = (today, res[0], res[1])
        return res
    return items, source


# ==================== 2. 腾讯前复权日线持久化缓存（冷启动分段拉齐 2019-06~今，日常增量） ====================

def _tencent_fetch_slice(symbol, start_str=None, end_str=None, count=640, timeout=8):
    if start_str and end_str:
        param = f"{symbol},day,{start_str},{end_str},{count},qfq"
    else:
        param = f"{symbol},day,,,{count},qfq"
    url = f"http://proxy.finance.qq.com/ifzqgtimg/appstock/app/fqkline/get?param={param}"
    r = requests.get(url, timeout=timeout)
    if r.status_code != 200:
        return []
    node = (r.json().get("data") or {}).get(symbol) or {}
    klines = node.get("qfqday") or node.get("day") or []
    out = []
    for k in klines:
        if len(k) < 6:
            continue
        try:
            c = float(k[2])
            v = float(k[5])
            if c > 0:
                out.append([str(k[0]), round(c, 5), round(v, 2)])  # [day, close, volume_lots]
        except Exception:
            continue
    return out


def _fetch_full_history(symbol, start_year=2019):
    """按 2.2 年一段分页拉取自 start_year-06-01 至今的完整前复权日线。"""
    now = bj_now()
    slices = []
    cur = datetime(start_year, 6, 1)
    while cur <= now:
        nxt = min(now + timedelta(days=2), cur + timedelta(days=820))
        slices.append((cur.strftime("%Y-%m-%d"), nxt.strftime("%Y-%m-%d")))
        if nxt >= now:
            break
        cur = nxt - timedelta(days=25)

    by_day = {}
    for s0, s1 in slices:
        try:
            rows = _tencent_fetch_slice(symbol, s0, s1, count=640, timeout=8)
            for row in rows:
                by_day[row[0]] = row
        except Exception:
            continue
    return [by_day[d] for d in sorted(by_day.keys())]


def _update_one_kline(symbol, old_entry, today_str):
    """单只 ETF 历史日线增量更新（若遇到分红除权、缺口或缺少 2016 早期历史则自动补齐）。"""
    old_rows = (old_entry or {}).get("rows") or []
    old_date = (old_entry or {}).get("date") or ""
    old_start_yr = (old_entry or {}).get("startYear", 2019)
    is_core = symbol[2:] in CORE_CODES or symbol[2:] in WILDCARD_CODES or symbol[2:] in (BOND_CODE, CASH_CODE, HS300_CODE)
    # 仅当 ETF 在 2019-07-01 之前已有行情时才需要向前回补 2016~2019 历史（2020年后上市的新ETF免重拉）
    need_early_backfill = (
        old_start_yr > KLINE_START_YEAR
        and len(old_rows) > 0
        and old_rows[0][0] <= "2019-07-01"
    )
    if old_date == today_str and not need_early_backfill and (not is_core or len(old_rows) >= 40):
        if old_start_yr > KLINE_START_YEAR:
            return symbol, {"date": old_date, "startYear": KLINE_START_YEAR, "rows": old_rows}, True
        return symbol, old_entry, False

    if len(old_rows) >= 120 and not need_early_backfill:
        # 增量拉最近 30 天，检查新旧区间是否衔接且重叠日无除权偏移
        try:
            recent = _tencent_fetch_slice(symbol, count=30, timeout=6)
            if recent:
                old_map = {r[0]: r for r in old_rows}
                old_last_day = old_rows[-1][0]
                need_full = False
                overlap = 0
                if recent[0][0] > old_last_day:
                    # 停机/断更超过 30 个交易日，新旧数据出现缺口 -> 必须全量重拉补齐
                    need_full = True
                else:
                    for r in recent[:15]:
                        if r[0] in old_map:
                            overlap += 1
                            prev_c = old_map[r[0]][1]
                            if prev_c > 0 and abs(r[1] / prev_c - 1.0) > 0.003:
                                need_full = True
                                break
                    if overlap == 0:
                        need_full = True
                if not need_full:
                    for r in recent:
                        old_map[r[0]] = r
                    merged = [old_map[d] for d in sorted(old_map.keys())]
                    return symbol, {"date": today_str, "startYear": KLINE_START_YEAR, "rows": merged}, True
        except Exception:
            if old_rows:
                return symbol, old_entry, False

    # 冷启动、除权偏移或需要回补 2016 早期历史 -> 全量分段拉取
    try:
        full_rows = _fetch_full_history(symbol, start_year=KLINE_START_YEAR)
        if full_rows:
            return symbol, {"date": today_str, "startYear": KLINE_START_YEAR, "rows": full_rows}, True
        if not is_core:
            return symbol, {"date": today_str, "startYear": KLINE_START_YEAR, "rows": old_rows}, True
    except Exception:
        pass
    return symbol, old_entry, False


def _save_tail_cache(today_str, full_cache, etf_metas):
    """提取最近 TAIL_KEEP_DAYS 行生成轻量尾部缓存（~350KB），供热请求零拷贝直读。"""
    tail_syms = {}
    for meta in etf_metas:
        sym = f"{meta['market']}{meta['code']}"
        rows = (full_cache.get(sym) or {}).get("rows") or []
        if rows:
            tail_syms[sym] = rows[-TAIL_KEEP_DAYS:]
    _atomic_write_json(KLINE_TAIL_CACHE_FILE, {"date": today_str, "syms": tail_syms})
    _MEM["tail"] = (today_str, tail_syms)
    return tail_syms


def sync_all_klines(etf_metas):
    """并行同步全部核心 + 行业 ETF 的历史前复权日线（持久化落盘，单日仅同步一次）。"""
    today_str = bj_now().strftime("%Y-%m-%d")
    cache = _read_json(KLINE_CACHE_FILE)
    if not isinstance(cache, dict):
        cache = {}

    todo = []
    for meta in etf_metas:
        sym = f"{meta['market']}{meta['code']}"
        entry = cache.get(sym)
        is_core = meta["code"] in CORE_CODES or meta["code"] in WILDCARD_CODES or meta["code"] in (BOND_CODE, CASH_CODE, HS300_CODE)
        need_backfill = bool(entry) and entry.get("startYear", 2019) > KLINE_START_YEAR
        if not entry or entry.get("date") != today_str or need_backfill or (is_core and len(entry.get("rows") or []) < 40):
            todo.append((sym, entry))

    changed = False
    if todo:
        _log(f"同步 {len(todo)}/{len(etf_metas)} 只 ETF 历史前复权日线...")
        with ThreadPoolExecutor(max_workers=16) as ex:
            futs = [ex.submit(_update_one_kline, sym, ent, today_str) for sym, ent in todo]
            for fut in as_completed(futs):
                try:
                    sym, new_ent, did = fut.result()
                    if did and new_ent:
                        cache[sym] = new_ent
                        changed = True
                except Exception:
                    continue
        if changed:
            _atomic_write_json(KLINE_CACHE_FILE, cache)
    _save_tail_cache(today_str, cache, etf_metas)
    return cache


def load_kline_tail_fast(etf_metas):
    """热请求直读进程内存 / 350KB 尾部缓存，避免每次重读 4.2MB 多年全量 K 线。"""
    today_str = bj_now().strftime("%Y-%m-%d")
    core_syms = list(dict.fromkeys(
        f"{m['market']}{m['code']}" for m in (CORE_POOL + EXTRA_ANCHORS + WILDCARD_CANDIDATES)
    ))

    mem_tail = _MEM.get("tail")
    if mem_tail and mem_tail[0] == today_str:
        ts = mem_tail[1]
        if all(len(ts.get(s) or []) >= 40 for s in core_syms):
            return None, ts

    disk_tail = _read_json(KLINE_TAIL_CACHE_FILE)
    if disk_tail.get("date") == today_str and isinstance(disk_tail.get("syms"), dict):
        ts = disk_tail["syms"]
        if all(len(ts.get(s) or []) >= 40 for s in core_syms):
            _MEM["tail"] = (today_str, ts)
            return None, ts

    full_cache = sync_all_klines(etf_metas)
    return full_cache, _MEM["tail"][1]


# ==================== 3. 腾讯批量实时行情 ====================

def _fetch_realtime_one_batch(batch):
    part = {}
    sess = _get_http_session()
    url = f"https://qt.gtimg.cn/q={','.join(batch)}"
    r = sess.get(url, timeout=6)
    if r.status_code != 200:
        return part
    for sym, data_str in re.findall(r'v_(\w+)="([^"]*)"', r.text):
        if not data_str:
            continue
        fields = data_str.split("~")
        try:
            cur = float(fields[3]) if len(fields) > 3 and fields[3] else 0.0
            pre = float(fields[4]) if len(fields) > 4 and fields[4] else 0.0
            vol_lots = float(fields[6]) if len(fields) > 6 and fields[6] else 0.0
            chg_pct = float(fields[32]) if len(fields) > 32 and fields[32] else (
                (cur / pre - 1.0) * 100.0 if cur > 0 and pre > 0 else 0.0
            )
            t_str = fields[30] if len(fields) > 30 else ""
            t_date = f"{t_str[:4]}-{t_str[4:6]}-{t_str[6:8]}" if len(t_str) >= 8 else ""
            t_hms = f"{t_str[8:10]}:{t_str[10:12]}:{t_str[12:14]}" if len(t_str) >= 14 else ""
            if cur > 0:
                part[sym[2:]] = {
                    "price": cur,
                    "pre_close": pre,
                    "change_pct": round(chg_pct, 2),
                    "volume_lots": vol_lots,
                    "trade_date": t_date,
                    "trade_time": t_hms,
                }
        except Exception:
            continue
    return part


def fetch_realtime_batch(etf_metas):
    """并发批量拉取实时行情（每批 50 只、3 批并发往返 ~130ms，绝不缓存）。"""
    out = {}
    syms = [f"{m['market']}{m['code']}" for m in etf_metas]
    batches = [syms[i: i + 50] for i in range(0, len(syms), 50) if syms[i: i + 50]]
    if len(batches) == 1:
        try:
            return _fetch_realtime_one_batch(batches[0])
        except Exception as e:
            _log(f"腾讯实时行情失败: {e}")
            return out
    with ThreadPoolExecutor(max_workers=min(4, len(batches))) as ex:
        futs = [ex.submit(_fetch_realtime_one_batch, b) for b in batches]
        for fut in as_completed(futs):
            try:
                out.update(fut.result())
            except Exception as e:
                _log(f"腾讯实时行情并发批次失败: {e}")
    return out


# ==================== 4. 核心数学指标（与聚宽 v3 / v5.1 完全一致） ====================

def calc_weighted_reg(price_arr):
    """线性权重 (1->2) 对数回归，返回 (ann_ret, r_squared)."""
    y = np.log(price_arr)
    x = np.arange(len(y), dtype=float)
    w = np.linspace(1.0, 2.0, len(y))
    slope, intercept = np.polyfit(x, y, 1, w=w)
    ann = math.exp(min(slope * 250.0, 10.0)) - 1.0
    y_hat = slope * x + intercept
    y_bar = np.average(y, weights=w)
    ss_res = float(np.sum(w * (y - y_hat) ** 2))
    ss_tot = float(np.sum(w * (y - y_bar) ** 2))
    r2 = max(0.0, 1.0 - ss_res / ss_tot) if ss_tot > 1e-12 else 0.0
    return float(ann), float(r2)


def precompute_features(close_df, money_wan_df):
    """向量化预计算回测与实盘所需的滚动动量、波动率、防暴跌、MA20 等指标。"""
    n_days = len(close_df)
    feats = {}

    def rolling_wreg(arr, lb):
        """纯矩阵向量化加权对数回归（数学与逐日 polyfit 完全等价，耗时从 ~12s 降至 ~0.15s）。"""
        w = np.linspace(1.0, 2.0, lb + 1)
        w2 = w * w  # np.polyfit 内部最小化 sum((w*res)^2) = sum(w^2 * res^2)
        x = np.arange(lb + 1, dtype=float)
        sw = float(np.sum(w))
        sw2 = float(np.sum(w2))
        x_bar = float(np.sum(w2 * x) / sw2)
        xd = x - x_bar
        w2_xd = w2 * xd
        sxx = float(np.sum(w2 * xd * xd))
        ann_out = np.full(n_days, np.nan)
        r2_out = np.full(n_days, np.nan)
        if n_days <= lb:
            return ann_out, r2_out
        valid = arr > 0
        log_a = np.where(valid, np.log(np.where(valid, arr, 1.0)), np.nan)
        wins = np.lib.stride_tricks.sliding_window_view(log_a, lb + 1)
        ok = ~np.isnan(wins).any(axis=1)
        if not ok.any():
            return ann_out, r2_out
        W = wins[ok]
        y_bar_w2 = (W @ w2) / sw2
        slope = (W @ w2_xd) / sxx
        intercept = y_bar_w2 - slope * x_bar
        ann_vals = np.exp(np.minimum(slope * 250.0, 10.0)) - 1.0
        y_hat = slope[:, None] * x[None, :] + intercept[:, None]
        y_bar_w = (W @ w) / sw
        ss_res = ((W - y_hat) ** 2) @ w
        ss_tot = ((W - y_bar_w[:, None]) ** 2) @ w
        r2_vals = np.where(ss_tot > 1e-12, np.maximum(0.0, 1.0 - ss_res / ss_tot), 0.0)
        out_idx = np.nonzero(ok)[0] + lb
        ann_out[out_idx] = ann_vals
        r2_out[out_idx] = r2_vals
        return ann_out, r2_out

    x40 = np.arange(41, dtype=float)
    x40_d = x40 - float(np.mean(x40))
    sxx40 = float(np.sum(x40_d * x40_d))

    for code in close_df.columns:
        arr = close_df[code].values.astype(float)
        m_arr = money_wan_df[code].values.astype(float) if code in money_wan_df.columns else np.full(n_days, np.nan)
        valid = arr > 0
        log_p = np.where(valid, np.log(np.where(valid, arr, 1.0)), np.nan)
        dlog = pd.Series(np.diff(log_p, prepend=np.nan))

        vol20 = np.maximum(dlog.rolling(20).std(ddof=0).values * math.sqrt(250.0), 0.05)
        vol10 = np.maximum(dlog.rolling(10).std(ddof=0).values * math.sqrt(250.0), 0.05)
        vol40 = np.maximum(dlog.rolling(40, min_periods=20).std(ddof=1).values * math.sqrt(250.0), 0.05)

        ratios = np.full(n_days, np.nan)
        ratios[1:] = np.where(arr[:-1] > 0, arr[1:] / arr[:-1], np.nan)
        min_d3 = pd.Series(ratios).rolling(3).min().values

        ma20 = pd.Series(arr).rolling(20).mean().values
        m5_wan = pd.Series(m_arr).rolling(5, min_periods=1).mean().values
        m20_wan = pd.Series(m_arr).rolling(20, min_periods=5).mean().values

        ann15, _ = rolling_wreg(arr, SHORT_LOOKBACK)
        is_radar = (code in CORE_CODES) or (code in WILDCARD_CODES)
        ann25, r2_25 = rolling_wreg(arr, LOOKBACK_DAYS) if is_radar else (None, None)
        ann20, r2_20 = rolling_wreg(arr, BEAR_LOOKBACK_DAYS) if is_radar else (None, None)

        r2_40 = np.full(n_days, np.nan)
        if n_days > 40:
            wins40 = np.lib.stride_tricks.sliding_window_view(log_p, 41)
            ok40 = ~np.isnan(wins40).any(axis=1)
            if ok40.any():
                W40 = wins40[ok40]
                W40_0 = W40 - W40.mean(axis=1, keepdims=True)
                sl40 = (W40_0 @ x40_d) / sxx40
                yhat40 = sl40[:, None] * x40_d[None, :]
                ss_res40 = np.sum((W40_0 - yhat40) ** 2, axis=1)
                ss_tot40 = np.sum(W40_0 ** 2, axis=1)
                r2_40[np.nonzero(ok40)[0] + 40] = np.where(
                    ss_tot40 > 1e-12, np.maximum(0.0, 1.0 - ss_res40 / ss_tot40), 0.0
                )

        feats[code] = {
            "arr": arr,
            "vol20": vol20,
            "vol10": vol10,
            "vol40": vol40,
            "min_d3": min_d3,
            "ma20": ma20,
            "m5_wan": m5_wan,
            "m20_wan": m20_wan,
            "ann15": ann15,
            "ann25": ann25,
            "r2_25": r2_25,
            "ann20": ann20,
            "r2_20": r2_20,
            "r2_40": r2_40,
        }
    return feats


def precompute_live_features(close_df, money_wan_df):
    """热请求专用单日实盘特征计算（数学与 precompute_features 末尾日完全等价，耗时 ~3ms vs 730ms）。"""
    n_days = len(close_df)
    last = n_days - 1
    sqrt250 = math.sqrt(250.0)
    feats = {}

    def _wreg_last(log_p, lb):
        if n_days <= lb:
            return np.nan, np.nan
        win = log_p[last - lb: last + 1]
        if np.isnan(win).any():
            return np.nan, np.nan
        w = np.linspace(1.0, 2.0, lb + 1)
        w2 = w * w
        x = np.arange(lb + 1, dtype=float)
        sw2 = float(np.sum(w2))
        x_bar = float(np.sum(w2 * x) / sw2)
        xd = x - x_bar
        sxx = float(np.sum(w2 * xd * xd))
        y_bar_w2 = float(np.sum(w2 * win) / sw2)
        slope = float(np.sum(w2 * xd * (win - y_bar_w2)) / sxx)
        intercept = y_bar_w2 - slope * x_bar
        ann = math.exp(min(slope * 250.0, 10.0)) - 1.0
        y_hat = slope * x + intercept
        y_bar_w = float(np.average(win, weights=w))
        ss_res = float(np.sum(w * (win - y_hat) ** 2))
        ss_tot = float(np.sum(w * (win - y_bar_w) ** 2))
        r2 = max(0.0, 1.0 - ss_res / ss_tot) if ss_tot > 1e-12 else 0.0
        return float(ann), float(r2)

    def _r2_unweighted_last(log_p, lb=40):
        if n_days <= lb:
            return np.nan
        win = log_p[last - lb: last + 1]
        if np.isnan(win).any():
            return np.nan
        x = np.arange(lb + 1, dtype=float)
        xd = x - float(np.mean(x))
        sxx = float(np.sum(xd * xd))
        y0 = win - float(np.mean(win))
        sl = float(np.sum(xd * y0) / sxx)
        ss_res = float(np.sum((y0 - sl * xd) ** 2))
        ss_tot = float(np.sum(y0 ** 2))
        return float(max(0.0, 1.0 - ss_res / ss_tot)) if ss_tot > 1e-12 else 0.0

    def _slot(val):
        a = np.full(n_days, np.nan)
        a[last] = val
        return a

    for code in close_df.columns:
        arr = close_df[code].values.astype(float)
        m_arr = money_wan_df[code].values.astype(float) if code in money_wan_df.columns else np.full(n_days, np.nan)
        valid = arr > 0
        log_p = np.where(valid, np.log(np.where(valid, arr, 1.0)), np.nan)
        dlog = np.diff(log_p, prepend=np.nan)

        v20 = np.nan
        if n_days >= 20:
            s20 = dlog[-20:]
            if not np.isnan(s20).any():
                v20 = max(float(np.std(s20, ddof=0)) * sqrt250, 0.05)

        v10 = np.nan
        if n_days >= 10:
            s10 = dlog[-10:]
            if not np.isnan(s10).any():
                v10 = max(float(np.std(s10, ddof=0)) * sqrt250, 0.05)

        v40 = np.nan
        s40 = dlog[-40:]
        s40_ok = s40[~np.isnan(s40)]
        if len(s40_ok) >= 20:
            v40 = max(float(np.std(s40_ok, ddof=1)) * sqrt250, 0.05)

        md3 = np.nan
        if n_days >= 4:
            prev3 = arr[-4:-1]
            cur3 = arr[-3:]
            r3 = np.where(prev3 > 0, cur3 / prev3, np.nan)
            if not np.isnan(r3).any():
                md3 = float(np.min(r3))

        ma20_v = np.nan
        if n_days >= 20:
            a20 = arr[-20:]
            if not np.isnan(a20).any():
                ma20_v = float(np.mean(a20))

        m5_s = m_arr[-5:]
        m5_ok = m5_s[~np.isnan(m5_s)]
        m5_v = float(np.mean(m5_ok)) if len(m5_ok) >= 1 else np.nan

        a15, _ = _wreg_last(log_p, SHORT_LOOKBACK)
        r2_40_v = _r2_unweighted_last(log_p, 40)
        if code in CORE_CODES or code in WILDCARD_CODES:
            a25, r25 = _wreg_last(log_p, LOOKBACK_DAYS)
            a20, r20 = _wreg_last(log_p, BEAR_LOOKBACK_DAYS)
            ann25_arr, r2_arr = _slot(a25), _slot(r25)
            ann20_arr, r2_20_arr = _slot(a20), _slot(r20)
        else:
            ann25_arr, r2_arr = None, None
            ann20_arr, r2_20_arr = None, None

        feats[code] = {
            "arr": arr,
            "vol20": _slot(v20),
            "vol10": _slot(v10),
            "vol40": _slot(v40),
            "min_d3": _slot(md3),
            "ma20": _slot(ma20_v),
            "m5_wan": _slot(m5_v),
            "m20_wan": None,
            "ann15": _slot(a15),
            "ann25": ann25_arr,
            "r2_25": r2_arr,
            "ann20": ann20_arr,
            "r2_20": r2_20_arr,
            "r2_40": _slot(r2_40_v),
        }
    return feats


def discover_dynamic_pools_at(rets_df, money_wan_df, idx, industry_codes, name_map):
    """在历史或当日第 idx 行严格用截至 idx-1（若 idx>0）的前置窗口执行 v5.1 全市场血统发现。"""
    end_pos = max(0, idx)  # 截至 idx-1（不含 idx 当天），零未来函数
    start_pos = max(0, end_pos - AUTO_CORR_WINDOW)
    win_r = rets_df.iloc[start_pos:end_pos]
    win_m20 = money_wan_df.iloc[max(0, end_pos - 20):end_pos]

    if len(win_r) < 35:
        return (
            {"159915": ["159915"], "588000": ["588000"], "588220": ["588220"]},
            {},
            {},
        )

    def valid_anchor(col):
        if col not in win_r.columns:
            return None
        s = win_r[col].dropna()
        if len(s) < AUTO_CORR_MIN_PERIODS - 5 or float(s.std()) <= 1e-8:
            return None
        return win_r[col]

    s_cy = valid_anchor("159915")
    s_kc50 = valid_anchor("588000")
    s_kc100 = valid_anchor("588220")
    s_hs300 = valid_anchor(HS300_CODE)

    liquid = []
    avg_m_map = {}
    for code in industry_codes:
        if code not in win_r.columns or code not in win_m20.columns:
            continue
        sc = win_r[code]
        if int(sc.notna().sum()) < AUTO_CORR_MIN_PERIODS - 2:
            continue
        if int(sc.tail(15).isna().sum()) > 2:
            continue
        m20_s = win_m20[code].dropna()
        if len(m20_s) == 0:
            continue
        m20 = float(m20_s.mean())
        if np.isnan(m20) or m20 < AUTO_MIN_DAILY_MONEY_WAN:
            continue
        avg_m_map[code] = m20
        liquid.append(code)

    if not liquid:
        return (
            {"159915": ["159915"], "588000": ["588000"], "588220": ["588220"]},
            {},
            avg_m_map,
        )

    # 一次性 C 级矩阵算出当月「全部宽基锚点 + 全部高流行业」的两两相关系数（替代数万次 Series.corr 嵌套循环，提速 ~30x）
    all_b_list = list(dict.fromkeys(GROWTH_BROAD_CODES + WILDCARD_CODES))
    valid_b = [b for b in all_b_list if valid_anchor(b) is not None]
    mat_cols = list(dict.fromkeys(valid_b + liquid))
    full_corr = win_r[mat_cols].corr()
    full_corr_vals = full_corr.values
    col_pos = {c: i for i, c in enumerate(full_corr.columns)}

    def _rho(a, b):
        ia = col_pos.get(a)
        ib = col_pos.get(b)
        if ia is None or ib is None:
            return np.nan
        return float(full_corr_vals[ia, ib])

    corr_cy = full_corr["159915"] if s_cy is not None and "159915" in full_corr.columns else pd.Series([], dtype=float)
    corr_kc50 = full_corr["588000"] if s_kc50 is not None and "588000" in full_corr.columns else pd.Series([], dtype=float)
    corr_kc100 = full_corr["588220"] if s_kc100 is not None and "588220" in full_corr.columns else pd.Series([], dtype=float)
    corr_hs300 = full_corr[HS300_CODE] if s_hs300 is not None and HS300_CODE in full_corr.columns else pd.Series([], dtype=float)

    if not corr_kc50.empty and not corr_kc100.empty:
        corr_kc_any = pd.concat([corr_kc50, corr_kc100], axis=1).max(axis=1)
    elif not corr_kc50.empty:
        corr_kc_any = corr_kc50
    else:
        corr_kc_any = corr_kc100

    corr_lookup = {}

    def build_one(broad_code, s_target, c_target, c_other):
        if s_target is None or c_target.empty:
            return [broad_code]
        qualified = []
        for code in liquid:
            rho_t = float(c_target.get(code, np.nan))
            if np.isnan(rho_t) or rho_t < AUTO_CORR_FLOOR:
                continue
            # 宽基克隆过滤
            is_clone = False
            for c_anc in (corr_cy, corr_kc50, corr_kc100):
                if not c_anc.empty:
                    va = float(c_anc.get(code, np.nan))
                    if not np.isnan(va) and va >= AUTO_BROAD_CLONE_CORR:
                        is_clone = True
                        break
            if is_clone:
                continue
            # 必须比沪深300更贴近双创
            if not corr_hs300.empty:
                r300 = float(corr_hs300.get(code, np.nan))
                if not np.isnan(r300) and rho_t <= r300:
                    continue
            # 严格归属
            if c_other is not None and not c_other.empty:
                ro = float(c_other.get(code, np.nan))
                if not np.isnan(ro) and rho_t < ro:
                    continue
            qualified.append(code)
            corr_lookup[(broad_code, code)] = round(rho_t, 3)

        qualified.sort(key=lambda c: avg_m_map.get(c, 0.0), reverse=True)
        selected = []
        for code in qualified:
            is_twin = False
            for kept in selected:
                rp = _rho(code, kept)
                if not np.isnan(rp) and rp >= AUTO_TWIN_CORR:
                    is_twin = True
                    break
            if not is_twin:
                selected.append(code)
                if len(selected) >= 40:
                    break
        if broad_code not in selected:
            selected.append(broad_code)
        return selected

    cy_pool = build_one("159915", s_cy, corr_cy, corr_kc_any)
    kc50_pool = build_one("588000", s_kc50, corr_kc50, corr_cy)
    if s_kc100 is not None:
        kc100_pool = build_one("588220", s_kc100, corr_kc100, corr_cy)
    else:
        kc100_pool = list(dict.fromkeys([c for c in kc50_pool if c != "588000"] + ["588220"]))

    pool_map = {"159915": cy_pool, "588000": kc50_pool, "588220": kc100_pool}

    # 第0层外卡非双创宽基动态行业子池（纯因果，仅与异质宽基 corr<0.80 做排他对照，不改动双创三池）
    for wb in WILDCARD_CODES:
        if wb not in col_pos:
            pool_map[wb] = [wb]
            continue
        hetero_b = []
        for ob in valid_b:
            if ob != wb:
                bv = _rho(wb, ob)
                if not np.isnan(bv) and bv < WILDCARD_HETERO_CORR:
                    hetero_b.append(ob)
        qual = []
        for code in liquid:
            rb = _rho(wb, code)
            if np.isnan(rb) or rb < AUTO_CORR_FLOOR or rb >= AUTO_BROAD_CLONE_CORR:
                continue
            is_clone = False
            for ob in valid_b:
                vo = _rho(ob, code)
                if not np.isnan(vo) and vo >= AUTO_BROAD_CLONE_CORR:
                    is_clone = True
                    break
            if is_clone:
                continue
            if hetero_b:
                max_h = -1.0
                for ob in hetero_b:
                    vh = _rho(ob, code)
                    if not np.isnan(vh) and vh > max_h:
                        max_h = vh
                if rb <= max_h:
                    continue
            qual.append(code)
            corr_lookup[(wb, code)] = round(rb, 3)

        qual.sort(key=lambda c: avg_m_map.get(c, 0.0), reverse=True)
        sel = []
        for code in qual:
            is_twin = False
            for kept in sel:
                rp = _rho(code, kept)
                if not np.isnan(rp) and rp >= AUTO_TWIN_CORR:
                    is_twin = True
                    break
            if not is_twin:
                sel.append(code)
                if len(sel) >= 40:
                    break
        if wb not in sel:
            sel.append(wb)
        pool_map[wb] = sel

    return pool_map, corr_lookup, avg_m_map


def evaluate_wildcard_at(feats, idx, name_map):
    """
    第0层：牛市非双创宽基外卡判定（极简克制版 · 60日动量 · 只加入不替换 · 严格无未来函数）。
    触发需同时满足：
      1. 整体牛市：沪深300当前价 > MA60 且 > MA120；
      2. 非双创领头羊（50/300/500/1000/2000 中 60 日涨幅最高者）自身 60 日涨幅 >= 6%；
      3. 该非双创领头羊 60 日涨幅严格领先最强双创 >= 10%。
    """
    hs = feats.get(HS300_CODE)
    is_bull = False
    p_hs = ma60 = ma120 = None
    if hs is not None and idx >= WILDCARD_BULL_MA_LONG - 1:
        arr_h = hs["arr"]
        p_raw = float(arr_h[idx])
        w60 = arr_h[idx - WILDCARD_BULL_MA_SHORT + 1: idx + 1]
        w120 = arr_h[idx - WILDCARD_BULL_MA_LONG + 1: idx + 1]
        if math.isfinite(p_raw) and p_raw > 0 and not np.isnan(w60).any() and not np.isnan(w120).any():
            p_hs = p_raw
            ma60 = float(np.mean(w60))
            ma120 = float(np.mean(w120))
            is_bull = (p_hs > ma60) and (p_hs > ma120)

    lb = WILDCARD_LOOKBACK
    best_g_code, best_g_ret = None, None
    for gc in GROWTH_BROAD_CODES:
        fg = feats.get(gc)
        if fg is None or idx < lb:
            continue
        p0, p1 = float(fg["arr"][idx - lb]), float(fg["arr"][idx])
        if math.isfinite(p0) and math.isfinite(p1) and p0 > 0 and p1 > 0:
            rg = p1 / p0 - 1.0
            if best_g_ret is None or rg > best_g_ret:
                best_g_ret = rg
                best_g_code = gc

    cand_rows = []
    leader_code, leader_ret = None, None
    for wc in WILDCARD_CODES:
        fw = feats.get(wc)
        rw = None
        if fw is not None and idx >= lb:
            p0, p1 = float(fw["arr"][idx - lb]), float(fw["arr"][idx])
            if math.isfinite(p0) and math.isfinite(p1) and p0 > 0 and p1 > 0:
                rw = p1 / p0 - 1.0
                if leader_ret is None or rw > leader_ret:
                    leader_ret = rw
                    leader_code = wc
        cand_rows.append({
            "code": wc,
            "name": name_map.get(wc, wc),
            "ret60": _safe_round(rw * 100.0, 2) if rw is not None else None,
            "vsGrowth": _safe_round((rw - best_g_ret) * 100.0, 2) if (rw is not None and best_g_ret is not None) else None,
        })
    cand_rows.sort(key=lambda x: (x["ret60"] is None, -(x["ret60"] if x["ret60"] is not None else -999.0)))

    active_code = None
    lead_margin = (leader_ret - best_g_ret) if (leader_ret is not None and best_g_ret is not None) else None
    if not is_bull:
        reason = "沪深300未同时站上 MA60 与 MA120，市场非整体牛市，维持纯双创池"
    elif best_g_ret is None or leader_ret is None:
        reason = "历史窗口数据不足，维持纯双创池"
    elif leader_ret < WILDCARD_MIN_RET:
        reason = f"最强非双创 {name_map.get(leader_code, leader_code)} 60日涨幅 {leader_ret*100:+.1f}% 未达 +{WILDCARD_MIN_RET*100:.0f}% 门槛"
    elif lead_margin < WILDCARD_MARGIN:
        reason = f"最强非双创 {name_map.get(leader_code, leader_code)}({leader_ret*100:+.1f}%) 领先双创 {lead_margin*100:+.1f}%，未达 +{WILDCARD_MARGIN*100:.0f}% 门槛"
    else:
        active_code = leader_code
        reason = (
            f"牛市外卡激活：{name_map.get(active_code, active_code)} 60日 {leader_ret*100:+.1f}% "
            f"领先 {name_map.get(best_g_code, best_g_code)}({best_g_ret*100:+.1f}%) {lead_margin*100:+.1f}%，已加入第一层同场竞争"
        )

    return {
        "activeCode": active_code,
        "activeName": name_map.get(active_code, active_code) if active_code else None,
        "isBull": is_bull,
        "hs300Price": _safe_round(p_hs, 3),
        "hs300Ma60": _safe_round(ma60, 3),
        "hs300Ma120": _safe_round(ma120, 3),
        "bestGrowthCode": best_g_code,
        "bestGrowthName": name_map.get(best_g_code, best_g_code) if best_g_code else None,
        "bestGrowthRet60": _safe_round(best_g_ret * 100.0, 2) if best_g_ret is not None else None,
        "leaderCode": leader_code,
        "leaderName": name_map.get(leader_code, leader_code) if leader_code else None,
        "leaderRet60": _safe_round(leader_ret * 100.0, 2) if leader_ret is not None else None,
        "leadMargin": _safe_round(lead_margin * 100.0, 2) if lead_margin is not None else None,
        "reason": reason,
        "candidates": cand_rows,
    }


def evaluate_regime_at(feats, idx):
    """
    三态牛熊主周期判定（严格无未来函数，第一层全员共用同一把尺子）：
      - 明确牛市 (bull): 沪深300 > MA60 且 > MA120 -> 第一层全员统一 25 日（第0层牛市外卡就绪）
      - 全面深熊 (bear): 沪深300 与 创业板 同时 < MA60 且 < MA120 -> 第一层全员统一切 20 日
      - 震荡/结构市 (sideways): 其余情形 -> 第一层全员统一 25 日
    """
    def _ma_check(code):
        f = feats.get(code)
        if f is None or idx < BEAR_MA_LONG - 1:
            return None, None, None
        arr = f["arr"]
        p_raw = float(arr[idx])
        w60 = arr[idx - BEAR_MA_SHORT + 1: idx + 1]
        w120 = arr[idx - BEAR_MA_LONG + 1: idx + 1]
        if math.isfinite(p_raw) and p_raw > 0 and not np.isnan(w60).any() and not np.isnan(w120).any():
            return p_raw, float(np.mean(w60)), float(np.mean(w120))
        return None, None, None

    p_hs, hs_m60, hs_m120 = _ma_check(HS300_CODE)
    p_cy, cy_m60, cy_m120 = _ma_check(CY_CODE)

    hs_above = (p_hs is not None) and (p_hs > hs_m60) and (p_hs > hs_m120)
    hs_below = (p_hs is not None) and (p_hs < hs_m60) and (p_hs < hs_m120)
    cy_below = (p_cy is not None) and (p_cy < cy_m60) and (p_cy < cy_m120)

    is_deep_bear = hs_below and cy_below
    if is_deep_bear:
        state = "bear"
        label = "全面深熊"
        active_lb = BEAR_LOOKBACK_DAYS
        reason = "沪深300与创业板双破 MA60 & MA120，第一层全员统一切 20 日灵敏周期"
    elif hs_above:
        state = "bull"
        label = "明确牛市"
        active_lb = LOOKBACK_DAYS
        reason = "沪深300站上 MA60 & MA120，第一层全员统一 25 日周期"
    else:
        state = "sideways"
        label = "震荡 / 结构市"
        active_lb = LOOKBACK_DAYS
        reason = "市场处于震荡或结构分化，第一层全员统一保持 25 日周期"

    return {
        "state": state,
        "label": label,
        "isDeepBear": is_deep_bear,
        "isBull": hs_above,
        "activeLookback": active_lb,
        "normalLookback": LOOKBACK_DAYS,
        "bearLookback": BEAR_LOOKBACK_DAYS,
        "maShort": BEAR_MA_SHORT,
        "maLong": BEAR_MA_LONG,
        "hs300Price": _safe_round(p_hs, 3),
        "hs300Ma60": _safe_round(hs_m60, 3),
        "hs300Ma120": _safe_round(hs_m120, 3),
        "hs300BelowBoth": hs_below,
        "cyPrice": _safe_round(p_cy, 3),
        "cyMa60": _safe_round(cy_m60, 3),
        "cyMa120": _safe_round(cy_m120, 3),
        "cyBelowBoth": cy_below,
        "reason": reason,
    }


def pick_defensive_at(feats, idx):
    f = feats.get(BOND_CODE)
    if f is not None:
        p = f["arr"][idx]
        m = f["ma20"][idx]
        if not np.isnan(p) and not np.isnan(m) and p > 0 and p >= m:
            return BOND_CODE
    return CASH_CODE


def evaluate_day_signal(feats, idx, ver_cfg, pool_map=None, active_codes=None, lookback_days=None):
    """计算单个交易日（含历史日或实时日）在给定版本参数下的目标权重与明细。"""
    r2_floor = ver_cfg["r2_floor"]
    vol_target = ver_cfg["vol_target"]
    dual_split = ver_cfg["enable_dual_growth_split"]
    use_proxy = ver_cfg["enable_board_proxy"]
    proxy_lb = ver_cfg["proxy_lookback"]

    lb = BEAR_LOOKBACK_DAYS if lookback_days == BEAR_LOOKBACK_DAYS else LOOKBACK_DAYS
    ann_key, r2_key = ("ann20", "r2_20") if lb == BEAR_LOOKBACK_DAYS else ("ann25", "r2_25")

    eval_codes = active_codes if active_codes is not None else CORE_CODES
    cands = []
    for code in eval_codes:
        f = feats.get(code)
        if f is None or f.get(ann_key) is None or f.get(r2_key) is None:
            continue
        ann = f[ann_key][idx]
        r2 = f[r2_key][idx]
        v20 = f["vol20"][idx]
        v10 = f["vol10"][idx]
        md3 = f["min_d3"][idx]
        if any(np.isnan(x) for x in (ann, r2, v20, v10, md3)):
            continue
        dvol = v20 / math.sqrt(250.0)
        drop_lim = min(LOSS_ZSCORE_CAP, max(LOSS_ZSCORE_FLOOR, LOSS_ZSCORE_K * dvol))
        if md3 < (1.0 - drop_lim):
            continue
        if r2 < r2_floor or not (MIN_SCORE_THRESHOLD < ann < MAX_SCORE_THRESHOLD):
            continue
        if code != BOND_CODE:
            a15 = f["ann15"][idx]
            if np.isnan(a15) or a15 < 0.0:
                continue
        eff_v = max(v10, v20)
        alloc = 1.0 if (code == BOND_CODE or vol_target is None) else min(1.0, vol_target / eff_v)
        sc = (alloc * ann) / ((alloc * eff_v) ** VOL_POWER)
        cands.append({"code": code, "score": float(sc), "alloc": float(alloc), "eff_vol": float(eff_v)})

    cands.sort(key=lambda x: x["score"], reverse=True)

    slots = []
    if cands:
        c1 = cands[0]
        if dual_split and len(cands) >= 2 and c1["code"] in A_GROWTH_SET and cands[1]["code"] in A_GROWTH_SET:
            slots = [
                (c1["code"], 0.5, 0.5 * c1["alloc"]),
                (cands[1]["code"], 0.5, 0.5 * cands[1]["alloc"]),
            ]
        else:
            slots = [(c1["code"], 1.0, c1["alloc"])]

    weights = {}
    meta_by_code = {}
    used = set()
    for s_code, slot_share, w_broad in slots:
        chosen = s_code
        p_info = None
        if use_proxy and pool_map and s_code in pool_map:
            proxy_r2_floor = ver_cfg.get("proxy_r2_floor") or 0.0
            ranked = []
            for te in pool_map[s_code]:
                ft = feats.get(te)
                if ft is None:
                    continue
                arr = ft["arr"]
                if idx < proxy_lb or np.isnan(arr[idx]) or np.isnan(arr[idx - proxy_lb]) or arr[idx - proxy_lb] <= 0:
                    continue
                if te != s_code:
                    m5 = ft["m5_wan"][idx]
                    if np.isnan(m5) or m5 < PROXY_MIN_DAILY_MONEY_WAN:
                        continue
                    if proxy_r2_floor > 0.0:
                        r2_40_v = ft["r2_40"][idx]
                        if np.isnan(r2_40_v) or r2_40_v < proxy_r2_floor:
                            continue
                a15 = ft["ann15"][idx]
                md3 = ft["min_d3"][idx]
                v40 = ft["vol40"][idx]
                if any(np.isnan(x) for x in (a15, md3, v40)) or a15 < 0.0 or md3 < PROXY_LOSS_1D or v40 <= 0:
                    continue
                ret40 = arr[idx] / arr[idx - proxy_lb] - 1.0
                sc_t = ret40 / math.sqrt(v40)
                if sc_t > 0.0:
                    ranked.append((sc_t, ret40, te))
            ranked.sort(reverse=True)
            for sc_t, ret40, te in ranked:
                if te not in used:
                    chosen = te
                    p_info = {"ret40": float(ret40), "score40": float(sc_t)}
                    break
            if p_info is None and ranked:
                sc_t, ret40, te = ranked[0]
                chosen = te
                p_info = {"ret40": float(ret40), "score40": float(sc_t)}

        used.add(chosen)
        weights[chosen] = weights.get(chosen, 0.0) + w_broad
        meta_by_code[chosen] = {
            "source_board": s_code,
            "is_defensive": chosen in (BOND_CODE, CASH_CODE),
            "proxy_ret40": round(p_info["ret40"] * 100.0, 2) if p_info else None,
            "proxy_score": round(p_info["score40"], 3) if p_info else None,
        }

    used_w = float(sum(weights.values())) if weights else 0.0
    rem = max(0.0, 1.0 - used_w)
    if rem > 0.02:
        def_code = pick_defensive_at(feats, idx)
        weights[def_code] = weights.get(def_code, 0.0) + rem
        if def_code not in meta_by_code:
            meta_by_code[def_code] = {
                "source_board": None,
                "is_defensive": True,
                "proxy_ret40": None,
                "proxy_score": None,
            }

    return weights, meta_by_code


# ==================== 5. 历史回测引擎（截至上一交易日收盘，按天落盘缓存） ====================

def _calc_range_stats(nav_s, bench_s, trade_dates_set):
    if len(nav_s) < 5:
        return None
    nav_norm = nav_s / nav_s.iloc[0]
    rets = nav_norm.pct_change().dropna()
    tot = float(nav_norm.iloc[-1] - 1.0)
    n_days = max(1, len(rets))
    cagr = float((1.0 + tot) ** (250.0 / n_days) - 1.0) if (1.0 + tot) > 0 else -1.0
    vol = float(rets.std()) * math.sqrt(250.0) if len(rets) > 1 else 0.0
    sharpe = float((cagr - 0.04) / vol) if vol > 1e-8 else 0.0
    dd = nav_norm / nav_norm.cummax() - 1.0
    mdd = float(dd.min())
    trough_dt = dd.idxmin()
    peak_dt = nav_norm.loc[:trough_dt].idxmax()
    win_days = float((rets > 0).mean()) * 100.0 if len(rets) > 0 else 0.0

    b_ret = None
    if bench_s is not None and len(bench_s) >= 2:
        b_sub = bench_s.reindex(nav_s.index).ffill().bfill()
        if b_sub.iloc[0] > 0:
            b_ret = round(float(b_sub.iloc[-1] / b_sub.iloc[0] - 1.0) * 100.0, 2)

    t_cnt = sum(1 for d in trade_dates_set if nav_s.index[0] <= d <= nav_s.index[-1])
    return {
        "startDate": str(nav_s.index[0])[:10],
        "endDate": str(nav_s.index[-1])[:10],
        "totalReturn": round(tot * 100.0, 2),
        "cagr": round(cagr * 100.0, 2),
        "volatility": round(vol * 100.0, 2),
        "sharpe": round(sharpe, 2),
        "maxDrawdown": round(mdd * 100.0, 2),
        "mddStart": str(peak_dt)[:10],
        "mddEnd": str(trough_dt)[:10],
        "winDayRate": round(win_days, 1),
        "rebalanceCount": int(t_cnt),
        "benchReturn": b_ret,
    }


def run_historical_backtests(close_df, money_wan_df, feats, industry_codes, name_map, end_day_str):
    """运行三版本 BACKTEST_START_DATE ~ end_day_str 的完整历史回测并按天缓存。"""
    cached = _read_json(BACKTEST_CACHE_FILE)
    if (
        cached.get("schema") == BT_SCHEMA
        and cached.get("asOf") == end_day_str
        and isinstance(cached.get("versions"), dict)
        and len(cached["versions"]) == len(VERSIONS)
    ):
        return cached

    _log(f"计算历史回测 ({BACKTEST_START_DATE} ~ {end_day_str})...")
    sub_dates = close_df.loc[BACKTEST_START_DATE:end_day_str].index
    if len(sub_dates) < 30:
        return None

    rets_df = close_df.pct_change()
    d2i = {d: i for i, d in enumerate(close_df.index)}

    # 按月预计算全市场动态发现池 & 第0层牛市外卡（极简克制版：月初首个交易日判定，只加入不替换）
    monthly_pools = {}
    monthly_wildcards = {}
    last_ym = None
    cur_pool = {"159915": ["159915"], "588000": ["588000"], "588220": ["588220"]}
    cur_wc_code = None
    latest_month_wc = None
    for dt in sub_dates:
        ym = (dt.year, dt.month)
        if ym != last_ym:
            idx_m = d2i[dt]
            cur_pool, _, _ = discover_dynamic_pools_at(rets_df, money_wan_df, idx_m, industry_codes, name_map)
            wc_info = evaluate_wildcard_at(feats, idx_m, name_map)
            wc_info["evalDate"] = dt.strftime("%Y-%m-%d")
            cur_wc_code = wc_info["activeCode"]
            latest_month_wc = wc_info
            last_ym = ym
        monthly_pools[dt] = cur_pool
        monthly_wildcards[dt] = cur_wc_code

    # 预计算每日三态深熊主周期（严格因果：300与创业板同时 < MA60 且 < MA120 时全员统一切 20 日）
    daily_active_lb = {}
    if HS300_CODE in close_df.columns and CY_CODE in close_df.columns:
        hs_s = close_df[HS300_CODE].astype(float)
        cy_s = close_df[CY_CODE].astype(float)
        hs_m60 = hs_s.rolling(BEAR_MA_SHORT).mean()
        hs_m120 = hs_s.rolling(BEAR_MA_LONG).mean()
        cy_m60 = cy_s.rolling(BEAR_MA_SHORT).mean()
        cy_m120 = cy_s.rolling(BEAR_MA_LONG).mean()
        bear_mask = (hs_s < hs_m60) & (hs_s < hs_m120) & (cy_s < cy_m60) & (cy_s < cy_m120)
        for dt in sub_dates:
            daily_active_lb[dt] = BEAR_LOOKBACK_DAYS if bool(bear_mask.loc[dt]) else LOOKBACK_DAYS
    else:
        for dt in sub_dates:
            daily_active_lb[dt] = LOOKBACK_DAYS

    bench_s = close_df[HS300_CODE].loc[sub_dates].ffill().bfill() if HS300_CODE in close_df.columns else None
    nav_series_map = {}
    ver_results = {}

    for ver in VERSIONS:
        vkey = ver["key"]
        nav = 1.0
        weights = {}
        entry_dates = {}
        last_meta = {}
        nav_pts = []
        recent_trades = []
        trade_dates = set()

        for step_i, dt in enumerate(sub_dates):
            idx = d2i[dt]
            dt_s = dt.strftime("%Y-%m-%d")

            # 1. 先按昨日收盘持仓结算今日收益
            if idx > 0 and weights:
                dr = 0.0
                for c, w in weights.items():
                    p0 = feats[c]["arr"][idx - 1]
                    p1 = feats[c]["arr"][idx]
                    if not np.isnan(p0) and not np.isnan(p1) and p0 > 0:
                        dr += w * (p1 / p0 - 1.0)
                nav *= (1.0 + dr)
            nav_pre_trade = nav

            # 2. 当日按策略信号调仓（10% 漂移死区 + 双边万二费率，银华日利免佣；外卡激活时只加入不替换；深熊全员统一切20日）
            wc_code = monthly_wildcards[dt]
            day_codes = list(dict.fromkeys(CORE_CODES + [wc_code])) if wc_code else CORE_CODES
            new_w, meta_map = evaluate_day_signal(
                feats,
                idx,
                ver,
                monthly_pools[dt] if ver["enable_board_proxy"] else None,
                active_codes=day_codes,
                lookback_days=daily_active_lb[dt],
            )
            actual_w = dict(weights)
            cost = 0.0
            sold_items = []
            bought_items = []
            changed_today = False

            for s in set(weights.keys()) | set(new_w.keys()):
                ow = weights.get(s, 0.0)
                nw = new_w.get(s, 0.0)
                if ow > 0 and nw > 0 and abs(nw - ow) < REBAL_TOL:
                    continue
                dw = nw - ow
                if abs(dw) > 1e-4:
                    changed_today = True
                    if s != CASH_CODE:
                        cost += abs(dw) * 0.0002  # 万一佣金 + 万一滑点（对齐聚宽）
                    actual_w[s] = nw
                    if dw < 0:
                        sold_items.append(f"{name_map.get(s, s)}({ow*100:.0f}%→{nw*100:.0f}%)")
                    else:
                        bought_items.append(f"{name_map.get(s, s)}({ow*100:.0f}%→{nw*100:.0f}%)")

            actual_w = {k: v for k, v in actual_w.items() if v > 1e-4}
            tot_w = sum(actual_w.values())
            if tot_w > 1.0001:
                actual_w = {k: v / tot_w for k, v in actual_w.items()}

            if changed_today:
                if recent_trades:
                    prev_tr = recent_trades[-1]
                    prev_nav0 = prev_tr.pop("_nav_start")
                    prev_step0 = prev_tr.pop("_step_start")
                    prev_tr["endDate"] = dt_s
                    prev_tr["holdDays"] = int(step_i - prev_step0)
                    prev_tr["returnPct"] = round((nav_pre_trade / prev_nav0 - 1.0) * 100.0, 2) if prev_nav0 > 0 else 0.0
                    prev_tr["isOpen"] = False
                nav *= (1.0 - cost)
                trade_dates.add(dt)
                for s in list(entry_dates.keys()):
                    if s not in actual_w:
                        del entry_dates[s]
                for s in actual_w:
                    if s not in entry_dates:
                        entry_dates[s] = dt_s
                recent_trades.append({
                    "date": dt_s,
                    "sold": sold_items,
                    "bought": bought_items,
                    "target": " + ".join(
                        f"{name_map.get(k, k)} {v*100:.0f}%"
                        for k, v in sorted(actual_w.items(), key=lambda kv: -kv[1])
                    ),
                    "_nav_start": nav,
                    "_step_start": step_i,
                })

            weights = actual_w
            last_meta = meta_map
            nav_pts.append((dt, nav))

        if recent_trades:
            last_tr = recent_trades[-1]
            last_nav0 = last_tr.pop("_nav_start")
            last_step0 = last_tr.pop("_step_start")
            last_tr["endDate"] = end_day_str
            last_tr["holdDays"] = int((len(sub_dates) - 1) - last_step0)
            last_tr["returnPct"] = round((nav / last_nav0 - 1.0) * 100.0, 2) if last_nav0 > 0 else 0.0
            last_tr["isOpen"] = True

        nav_s = pd.Series([v for _, v in nav_pts], index=[d for d, _ in nav_pts])
        nav_series_map[vkey] = nav_s

        # 4 个回测区间统计：近1年 / 近3年 / 2020至今 / 2017至今
        last_dt = nav_s.index[-1]
        ranges = {}
        for rkey, spec in (("1y", 1), ("3y", 3), ("2020", "2020-01-02"), ("all", None)):
            if spec is None:
                sub_nav = nav_s
            elif isinstance(spec, str):
                sub_nav = nav_s.loc[nav_s.index >= pd.Timestamp(spec)]
            else:
                cutoff = last_dt - pd.DateOffset(years=spec)
                sub_nav = nav_s.loc[nav_s.index >= cutoff]
            ranges[rkey] = _calc_range_stats(sub_nav, bench_s, trade_dates)

        # 分年度统计
        yearly = []
        prev_end_nav = float(nav_s.iloc[0])
        prev_end_b = float(bench_s.iloc[0]) if bench_s is not None else None
        for yr in sorted(set(nav_s.index.year)):
            sub_y = nav_s.loc[nav_s.index.year == yr]
            if len(sub_y) < 2:
                continue
            y_ret = (float(sub_y.iloc[-1]) / prev_end_nav - 1.0) * 100.0
            y_mdd = float((sub_y / sub_y.cummax() - 1.0).min()) * 100.0
            b_yr = None
            if bench_s is not None and prev_end_b and prev_end_b > 0:
                sub_by = bench_s.loc[bench_s.index.year == yr]
                if len(sub_by) > 0:
                    b_yr = round((float(sub_by.iloc[-1]) / prev_end_b - 1.0) * 100.0, 2)
                    prev_end_b = float(sub_by.iloc[-1])
            yearly.append({
                "year": int(yr),
                "ret": round(y_ret, 2),
                "mdd": round(y_mdd, 2),
                "benchRet": b_yr,
            })
            prev_end_nav = float(sub_y.iloc[-1])

        # 截至上一交易日收盘确认的「当前持仓」
        cur_holdings = []
        for c, w in sorted(weights.items(), key=lambda kv: (kv[0] in (BOND_CODE, CASH_CODE), -kv[1])):
            ed = entry_dates.get(c, end_day_str)
            hold_days = int(len(nav_s.loc[ed:])) if ed in [d.strftime("%Y-%m-%d") for d in nav_s.index] else 1
            mm = last_meta.get(c) or {}
            sb = mm.get("source_board")
            cur_holdings.append({
                "code": c,
                "name": name_map.get(c, c),
                "weight": round(w * 100.0, 1),
                "entryDate": ed,
                "holdDays": hold_days,
                "isDefensive": c in (BOND_CODE, CASH_CODE),
                "sourceBoard": sb,
                "sourceBoardName": name_map.get(sb, sb) if sb else None,
            })

        ver_results[vkey] = {
            "asOf": end_day_str,
            "currentHoldings": cur_holdings,
            "ranges": ranges,
            "yearly": yearly,
            "recentTrades": list(reversed(recent_trades[-100:])),
        }

    # 统一构造精简共享净值曲线（每 4 个交易日采样 + 保留首尾与 2020-01-02 切分锚点，约 610 点）
    all_idx = list(range(len(sub_dates)))
    sample_set = set(all_idx[::4])
    sample_set.add(all_idx[-1])
    for k, dt in enumerate(sub_dates):
        if dt >= pd.Timestamp("2020-01-02"):
            sample_set.add(k)
            break
    sample_idx = sorted(sample_set)

    b0 = float(bench_s.iloc[0]) if bench_s is not None and bench_s.iloc[0] > 0 else None
    curve = []
    for k in sample_idx:
        dt = sub_dates[k]
        pt = {
            "day": dt.strftime("%Y-%m-%d"),
            "conservative": round(float(nav_series_map["conservative"].iloc[k]), 4),
            "balanced": round(float(nav_series_map["balanced"].iloc[k]), 4),
            "aggressive": round(float(nav_series_map["aggressive"].iloc[k]), 4),
        }
        if b0:
            pt["hs300"] = round(float(bench_s.iloc[k]) / b0, 4)
        curve.append(pt)

    # 同步预计算截至 end_day_str 的次日实盘动态子池（供热请求零耗时直读，零未来函数）
    lp_map, lp_corr, lp_avg_m = discover_dynamic_pools_at(
        rets_df, money_wan_df, len(close_df), industry_codes, name_map
    )

    result = {
        "schema": BT_SCHEMA,
        "asOf": end_day_str,
        "startDate": str(sub_dates[0])[:10],
        "versions": ver_results,
        "equityCurve": curve,
        "livePools": {
            "poolMap": lp_map,
            "corrLookup": [[b, c, v] for (b, c), v in lp_corr.items()],
            "avgMoney": {c: round(float(v), 2) for c, v in lp_avg_m.items()},
        },
        "monthWildcard": latest_month_wc,
    }
    _atomic_write_json(BACKTEST_CACHE_FILE, result)
    _MEM["bt"] = (end_day_str, result)
    return result


# ==================== 6. 实盘宽基雷达与动态子池明细构造 ====================

def build_broad_board(feats, idx, rt_map, name_map, active_wildcard=None, lookback_days=LOOKBACK_DAYS):
    rows = []
    lb = BEAR_LOOKBACK_DAYS if lookback_days == BEAR_LOOKBACK_DAYS else LOOKBACK_DAYS
    ann_key, r2_key = ("ann20", "r2_20") if lb == BEAR_LOOKBACK_DAYS else ("ann25", "r2_25")
    eval_codes = list(dict.fromkeys(CORE_CODES + [active_wildcard])) if active_wildcard else CORE_CODES
    for code in eval_codes:
        f = feats.get(code)
        if f is None or f.get(ann_key) is None or f.get(r2_key) is None:
            continue
        p = float(f["arr"][idx])
        if not math.isfinite(p):
            valid_arr = f["arr"][: idx + 1]
            valid_arr = valid_arr[np.isfinite(valid_arr)]
            p = float(valid_arr[-1]) if len(valid_arr) else 0.0
        ann25 = f[ann_key][idx]
        r2 = f[r2_key][idx]
        ann15 = f["ann15"][idx]
        v20 = f["vol20"][idx]
        v10 = f["vol10"][idx]
        md3 = f["min_d3"][idx]
        eff_v = max(v10, v20) if not np.isnan(v10) and not np.isnan(v20) else np.nan
        dvol = v20 / math.sqrt(250.0) if not np.isnan(v20) else 0.02
        drop_lim = min(LOSS_ZSCORE_CAP, max(LOSS_ZSCORE_FLOOR, LOSS_ZSCORE_K * dvol))
        loss_th = 1.0 - drop_lim

        status = "正常"
        if np.isnan(ann25) or np.isnan(r2) or np.isnan(md3):
            status = "数据不足"
        elif md3 < loss_th:
            status = "暴跌拦截"
        elif ann25 >= MAX_SCORE_THRESHOLD:
            status = "过热拦截"
        elif ann25 <= MIN_SCORE_THRESHOLD:
            status = "斜率为负"
        elif code != BOND_CODE and (np.isnan(ann15) or ann15 < 0.0):
            status = "15日转弱"
        elif r2 < 0.10:
            status = "杂波过滤"

        # 分别算稳健/均衡版得分 (r2>=0.10, vol_target=0.28) 与激进版得分 (r2>=0.10, vol_target=None)
        sc_std = None
        alloc_std = 0.0
        sc_agg = None
        if status == "正常":
            alloc_std = 1.0 if code == BOND_CODE else min(1.0, 0.28 / eff_v)
            sc_std = (alloc_std * ann25) / ((alloc_std * eff_v) ** VOL_POWER)
            sc_agg = ann25 / (eff_v ** VOL_POWER)

        rt = rt_map.get(code) or {}
        chg = rt.get("change_pct")
        if chg is None and idx > 0 and p > 0:
            prev_p = float(f["arr"][idx - 1])
            if math.isfinite(prev_p) and prev_p > 0:
                chg = _safe_round((p / prev_p - 1.0) * 100.0, 2)

        rows.append({
            "code": code,
            "name": name_map.get(code, code),
            "isWildcard": bool(active_wildcard and code == active_wildcard),
            "lookbackDays": lb,
            "price": _safe_round(p, 3, default=0.0),
            "changePct": _safe_round(chg, 2),
            "ann25": _safe_round(ann25 * 100.0, 1) if not np.isnan(ann25) else None,
            "ann15": _safe_round(ann15 * 100.0, 1) if not np.isnan(ann15) else None,
            "r2": _safe_round(r2, 3) if not np.isnan(r2) else None,
            "effVol": _safe_round(eff_v * 100.0, 1) if not np.isnan(eff_v) else None,
            "dropLimit": _safe_round(drop_lim * 100.0, 1, default=3.0),
            "allocStd": _safe_round(alloc_std * 100.0, 1, default=0.0),
            "scoreStd": _safe_round(sc_std, 3),
            "scoreAgg": _safe_round(sc_agg, 3),
            "status": status,
        })

    rows.sort(key=lambda x: (x["scoreStd"] is None, -(x["scoreStd"] or -999.0), -(x["scoreAgg"] or -999.0)))
    return rows


def build_dynamic_pool_view(feats, idx, pool_map, corr_lookup, avg_m_map, rt_map, name_map, active_wildcard=None):
    def _build_items(b_code):
        items = []
        for te in pool_map.get(b_code, []):
            ft = feats.get(te)
            if ft is None:
                continue
            arr = ft["arr"]
            p = float(arr[idx])
            if not math.isfinite(p) or p <= 0:
                continue
            ret40 = (p / float(arr[idx - 40]) - 1.0) if idx >= 40 and not np.isnan(arr[idx - 40]) and arr[idx - 40] > 0 else np.nan
            v40 = ft["vol40"][idx]
            r2_40 = ft["r2_40"][idx]
            a15 = ft["ann15"][idx]
            md3 = ft["min_d3"][idx]
            m5 = ft["m5_wan"][idx]
            sc40 = (ret40 / math.sqrt(v40)) if (not np.isnan(ret40) and not np.isnan(v40) and v40 > 0) else np.nan

            status = "合格"
            if te != b_code and (np.isnan(m5) or m5 < PROXY_MIN_DAILY_MONEY_WAN):
                status = "流动性不足"
            elif np.isnan(md3) or md3 < PROXY_LOSS_1D:
                status = "暴跌熔断"
            elif np.isnan(a15) or a15 < 0.0:
                status = "15日转弱"
            elif te != b_code and PROXY_R2_FLOOR > 0.0 and (np.isnan(r2_40) or r2_40 < PROXY_R2_FLOOR):
                status = "杂波过滤"
            elif np.isnan(sc40) or sc40 <= 0.0:
                status = "40日走弱"

            rt = rt_map.get(te) or {}
            chg = rt.get("change_pct")
            if chg is None and idx > 0 and math.isfinite(float(arr[idx - 1])) and float(arr[idx - 1]) > 0:
                chg = _safe_round((p / float(arr[idx - 1]) - 1.0) * 100.0, 2)

            items.append({
                "code": te,
                "name": name_map.get(te, te),
                "isFallback": te == b_code,
                "price": _safe_round(p, 3, default=0.0),
                "changePct": _safe_round(chg, 2),
                "ret40": _safe_round(float(ret40) * 100.0, 2) if not np.isnan(ret40) else None,
                "r2_40": _safe_round(float(r2_40), 3) if not np.isnan(r2_40) else None,
                "ann15": _safe_round(float(a15) * 100.0, 1) if not np.isnan(a15) else None,
                "score40": _safe_round(float(sc40), 3) if not np.isnan(sc40) else None,
                "corr120": corr_lookup.get((b_code, te), 1.0 if te == b_code else None),
                "avgMoneyYi": _safe_round(avg_m_map.get(te, float(m5) if not np.isnan(m5) else 0.0) / 10000.0, 2, default=0.0),
                "status": status,
            })

        items.sort(key=lambda x: (x["status"] != "合格", -(x["score40"] if x["score40"] is not None else -999.0)))
        return items[:12]

    out = {}
    for b_code, key in (("159915", "chinext"), ("588000", "kc50"), ("588220", "kc100")):
        out[key] = _build_items(b_code)
    if active_wildcard:
        out["wildcard"] = {
            "code": active_wildcard,
            "name": name_map.get(active_wildcard, active_wildcard),
            "items": _build_items(active_wildcard),
        }
    return out


def compute_action_diff(cur_holdings, rec_holdings, name_map):
    cur_map = {h["code"]: h["weight"] for h in cur_holdings}
    rec_map = {h["code"]: h["weight"] for h in rec_holdings}
    orders = []
    for c in set(cur_map.keys()) | set(rec_map.keys()):
        ow = cur_map.get(c, 0.0)
        nw = rec_map.get(c, 0.0)
        if ow > 0 and nw > 0 and abs(nw - ow) < REBAL_TOL * 100.0:
            continue
        if abs(nw - ow) < 1.0:
            continue
        if ow == 0 and nw > 0:
            side = "买入"
        elif nw == 0 and ow > 0:
            side = "清仓"
        elif nw > ow:
            side = "加仓"
        else:
            side = "减仓"
        orders.append({
            "side": side,
            "code": c,
            "name": name_map.get(c, c),
            "fromWeight": round(ow, 1),
            "toWeight": round(nw, 1),
        })

    orders.sort(key=lambda x: (0 if x["side"] in ("清仓", "减仓") else 1, -abs(x["toWeight"] - x["fromWeight"])))
    if not orders:
        return {
            "type": "hold",
            "label": "继续持有",
            "changed": False,
            "summary": "实时计算结果与昨日确认持仓一致（未超 10% 漂移死区），无需操作。",
            "orders": [],
        }

    all_def = all(h["isDefensive"] for h in rec_holdings)
    parts = [f"{o['side']} {o['name']}({o['fromWeight']:.0f}%→{o['toWeight']:.0f}%)" for o in orders]
    if all_def:
        return {
            "type": "defend",
            "label": "切入防御",
            "changed": True,
            "summary": "建议 14:20 前执行：" + "；".join(parts),
            "orders": orders,
        }
    return {
        "type": "rebalance",
        "label": "建议调仓",
        "changed": True,
        "summary": "建议 14:20 执行：" + "；".join(parts),
        "orders": orders,
    }


# ==================== 7. 主流程 ====================

def main():
    t0 = time.time()
    now = bj_now()

    # 1. 构建全市场 ETF 列表（核心 6 宽基 + 防御/锚点 + 第0层5大非双创宽基 + 新浪实时全市场纯行业）
    industry_items, uni_source = fetch_sina_etf_universe()
    all_metas_map = {}
    for m in CORE_POOL + EXTRA_ANCHORS + WILDCARD_CANDIDATES:
        if m["code"] not in all_metas_map:
            all_metas_map[m["code"]] = dict(m)
    for m in industry_items:
        if m["code"] not in all_metas_map:
            all_metas_map[m["code"]] = dict(m)
    all_metas = list(all_metas_map.values())
    name_map = {m["code"]: m["name"] for m in all_metas}
    non_ind_set = set(CORE_CODES) | set(WILDCARD_CODES) | {BOND_CODE, CASH_CODE, HS300_CODE}
    industry_codes = [m["code"] for m in industry_items if m["code"] not in non_ind_set]

    # 2. 快速加载最近 160 日尾部缓存（热请求不碰 4.2MB 全量历史），并并发拉取腾讯实时价（绝不缓存）
    full_kline_cache, tail_syms = load_kline_tail_fast(all_metas)
    rt_map = fetch_realtime_batch(all_metas)

    # 确定最新实时交易日 & 上一已确认交易日
    rt_dates = [v["trade_date"] for v in rt_map.values() if v.get("trade_date")]
    quote_date = max(rt_dates) if rt_dates else now.strftime("%Y-%m-%d")
    rt_times = [v["trade_time"] for v in rt_map.values() if v.get("trade_date") == quote_date and v.get("trade_time")]
    quote_time = max(rt_times) if rt_times else ""

    def _build_matrices(rows_by_sym):
        cs, ms = {}, {}
        for m in all_metas:
            code = m["code"]
            sym = f"{m['market']}{code}"
            raw_rows = rows_by_sym.get(sym) or []
            rows = _sanitize_qfq_rows(code, m["name"], raw_rows)
            if not rows:
                continue
            c_dict = {}
            m_dict = {}
            for day, c, v_lots in rows:
                cf = float(c)
                c_dict[day] = cf
                m_dict[day] = float(v_lots) * cf / 100.0
            rt = rt_map.get(code)
            if rt and rt.get("price", 0) > 0 and rt.get("trade_date") == quote_date:
                pf = float(rt["price"])
                c_dict[quote_date] = pf
                if rt.get("volume_lots", 0) > 0:
                    m_dict[quote_date] = float(rt["volume_lots"]) * pf / 100.0
            cs[code] = c_dict
            ms[code] = m_dict
        if "159915" not in cs or len(cs["159915"]) < 60:
            return None, None
        cdf = pd.DataFrame(cs).sort_index()
        mdf = pd.DataFrame(ms).reindex(cdf.index)
        cdf.index = pd.to_datetime(cdf.index)
        mdf.index = cdf.index
        return cdf, mdf

    c_live, m_live = _build_matrices(tail_syms)
    if c_live is None:
        print(json.dumps({
            "code": 500,
            "message": "未能拉取核心宽基历史K线，请检查腾讯行情接口网络与 DATA_DIR 缓存",
            "data": None,
        }, ensure_ascii=False))
        return

    # 交易时段状态判断（全部基于北京时间 UTC+8）
    live_idx_use = len(c_live) - 1
    live_day_str = c_live.index[live_idx_use].strftime("%Y-%m-%d")
    today_str = now.strftime("%Y-%m-%d")
    hm = now.hour * 100 + now.minute
    is_weekday = now.weekday() < 5
    is_trading_day = (live_day_str == today_str) and is_weekday
    in_session = is_trading_day and ((930 <= hm <= 1130) or (1300 <= hm <= 1500))
    is_lunch_break = is_trading_day and (1130 < hm < 1300)
    # 关键：仅当最后一根是「今日尚未收盘的实时价」（含午休 11:30~13:00 及 9:15~9:30 集合竞价）时，
    # 确认持仓与回测终点才退回前一个交易日；15:00 收盘后、次日盘前、周末最后一根已是完整收盘日！
    is_live_open = is_trading_day and (hm < 1500)

    if in_session:
        market_status = "盘中实时计算"
    elif is_lunch_break:
        market_status = "午休 · 实时试算"
    elif is_weekday and hm < 930:
        market_status = f"盘前待开盘 · 上日 {live_day_str}"
    elif is_trading_day and hm >= 1500:
        market_status = "今日已收盘"
    else:
        market_status = f"休市 · 最新交易日 {live_day_str}"

    prev_idx_local = max(0, live_idx_use - 1) if is_live_open else live_idx_use
    prev_confirmed_date = c_live.index[prev_idx_local].strftime("%Y-%m-%d")

    # 4. 优先命中内存 / 磁盘历史回测缓存（命中时单日实盘特征仅需 ~3ms，总耗时 ~120ms！）
    mem_bt = _MEM.get("bt")
    if mem_bt and mem_bt[0] == prev_confirmed_date:
        bt_cached = mem_bt[1]
    else:
        bt_cached = _read_json(BACKTEST_CACHE_FILE)
        if bt_cached.get("schema") == BT_SCHEMA and bt_cached.get("asOf") == prev_confirmed_date:
            _MEM["bt"] = (prev_confirmed_date, bt_cached)

    bt_hit = (
        bt_cached.get("schema") == BT_SCHEMA
        and bt_cached.get("asOf") == prev_confirmed_date
        and isinstance(bt_cached.get("versions"), dict)
        and len(bt_cached["versions"]) == len(VERSIONS)
    )
    if bt_hit:
        bt_data = bt_cached
        feats_live = precompute_live_features(c_live, m_live)
    else:
        if full_kline_cache is None:
            full_kline_cache = sync_all_klines(all_metas)
        full_rows_by_sym = {
            sym: (ent.get("rows") or []) for sym, ent in full_kline_cache.items() if isinstance(ent, dict)
        }
        close_df, money_wan_df = _build_matrices(full_rows_by_sym)
        if close_df is None:
            print(json.dumps({
                "code": 500,
                "message": "历史回测全量K线不完整，请稍后重试",
                "data": None,
            }, ensure_ascii=False))
            return
        full_prev_idx = max(0, len(close_df) - 2) if is_live_open else (len(close_df) - 1)
        feats_full = precompute_features(close_df, money_wan_df)
        bt_data = run_historical_backtests(
            close_df.iloc[: full_prev_idx + 1],
            money_wan_df.iloc[: full_prev_idx + 1],
            feats_full,
            industry_codes,
            name_map,
            prev_confirmed_date,
        )
        feats_live = feats_full
        live_idx_use = len(close_df) - 1

    # 6. 加载截至 prev_confirmed_date 的动态行业子池（优先零耗时复用缓存）
    lp_cached = (bt_data or {}).get("livePools")
    if lp_cached and isinstance(lp_cached.get("poolMap"), dict):
        live_pool_map = lp_cached["poolMap"]
        live_corr_lookup = {(b, c): v for b, c, v in (lp_cached.get("corrLookup") or [])}
        live_avg_m = lp_cached.get("avgMoney") or {}
    else:
        pool_end_pos = len(c_live) - 1 if is_live_open else len(c_live)
        live_pool_map, live_corr_lookup, live_avg_m = discover_dynamic_pools_at(
            c_live.pct_change(), m_live, pool_end_pos, industry_codes, name_map
        )

    # 6.5 第0层牛市非双创宽基外卡状态（极简克制版：月初首个交易日判定，只加入不替换）
    live_wc_info = evaluate_wildcard_at(feats_live, live_idx_use, name_map)
    live_wc_info["evalDate"] = live_day_str
    is_new_month_open = is_live_open and (live_day_str[:7] != prev_confirmed_date[:7])
    effective_wc = live_wc_info if is_new_month_open else ((bt_data or {}).get("monthWildcard") or live_wc_info)
    active_wildcard_code = effective_wc.get("activeCode")
    live_active_codes = list(dict.fromkeys(CORE_CODES + [active_wildcard_code])) if active_wildcard_code else CORE_CODES

    # 6.6 三态牛熊主周期判定（牛市/震荡全员统一 25 日；沪深300与创业板双破 MA60 & MA120 全面深熊时全员统一切 20 日）
    regime_info = evaluate_regime_at(feats_live, live_idx_use)
    live_active_lb = regime_info["activeLookback"]

    def _safe_price_and_chg(code):
        f_c = feats_live.get(code)
        p_val = None
        if f_c is not None:
            raw_p = float(f_c["arr"][live_idx_use])
            if math.isfinite(raw_p):
                p_val = raw_p
            else:
                v_arr = f_c["arr"][: live_idx_use + 1]
                v_arr = v_arr[np.isfinite(v_arr)]
                if len(v_arr):
                    p_val = float(v_arr[-1])
        rt = rt_map.get(code) or {}
        chg = rt.get("change_pct")
        if chg is None and f_c is not None and p_val is not None and live_idx_use > 0:
            prev_p = float(f_c["arr"][live_idx_use - 1])
            if math.isfinite(prev_p) and prev_p > 0:
                chg = (p_val / prev_p - 1.0) * 100.0
        return _safe_round(p_val, 3, default=0.0), _safe_round(chg, 2)

    versions_out = []
    for ver in VERSIONS:
        vkey = ver["key"]
        bt_v = (bt_data or {}).get("versions", {}).get(vkey) or {}
        raw_cur = bt_v.get("currentHoldings") or []
        cur_holdings = []
        for item in raw_cur:
            c = item["code"]
            p_clean, chg_clean = _safe_price_and_chg(c)
            enriched = dict(item)
            if p_clean is not None and p_clean > 0:
                enriched["price"] = p_clean
            if chg_clean is not None:
                enriched["changePct"] = chg_clean
            cur_holdings.append(enriched)

        if is_live_open:
            # 盘中（含午休）：拿最新实时价试算今日预计推荐，并与昨日确认持仓做差异对比
            rec_w, rec_meta = evaluate_day_signal(
                feats_live,
                live_idx_use,
                ver,
                live_pool_map if ver["enable_board_proxy"] else None,
                active_codes=live_active_codes,
                lookback_days=live_active_lb,
            )
            rec_holdings = []
            for c, w in sorted(rec_w.items(), key=lambda kv: (kv[0] in (BOND_CODE, CASH_CODE), -kv[1])):
                mm = rec_meta.get(c) or {}
                sb = mm.get("source_board")
                p_clean, chg_clean = _safe_price_and_chg(c)
                rec_holdings.append({
                    "code": c,
                    "name": name_map.get(c, c),
                    "weight": _safe_round(w * 100.0, 1, default=0.0),
                    "price": p_clean,
                    "changePct": chg_clean,
                    "isDefensive": c in (BOND_CODE, CASH_CODE),
                    "sourceBoard": sb,
                    "sourceBoardName": name_map.get(sb, sb) if sb else None,
                    "proxyRet40": _safe_round(mm.get("proxy_ret40"), 2),
                    "proxyScore": _safe_round(mm.get("proxy_score"), 3),
                })
            action = compute_action_diff(cur_holdings, rec_holdings, name_map)
        else:
            # 收盘后 / 盘前 / 周末：最新交易日已收盘确认，推荐持仓与确认持仓保持完全一致
            rec_holdings = [
                {
                    "code": h["code"],
                    "name": h["name"],
                    "weight": h["weight"],
                    "price": h.get("price", 0.0),
                    "changePct": h.get("changePct"),
                    "isDefensive": h["isDefensive"],
                    "sourceBoard": h.get("sourceBoard"),
                    "sourceBoardName": h.get("sourceBoardName"),
                    "proxyRet40": h.get("proxyRet40"),
                    "proxyScore": h.get("proxyScore"),
                }
                for h in cur_holdings
            ]
            action = {
                "type": "hold",
                "label": "收盘确认" if (is_trading_day and hm >= 1500) else "休市持仓",
                "changed": False,
                "summary": f"最新交易日 {live_day_str} 已收盘确认当前持仓，下个交易日 09:30 开盘后自动按实时价试算。",
                "orders": [],
            }

        versions_out.append({
            "key": vkey,
            "name": ver["name"],
            "subtitle": ver["subtitle"],
            "badge": ver["badge"],
            "tagline": ver["tagline"],
            "paramsDoc": ver["params_doc"],
            "params": {
                "enableBoardProxy": ver["enable_board_proxy"],
                "proxyLookback": ver["proxy_lookback"],
                "proxyR2Floor": ver.get("proxy_r2_floor"),
                "reCapExecVol": ver["re_cap_exec_vol"],
                "enableDualGrowthSplit": ver["enable_dual_growth_split"],
                "r2Floor": ver["r2_floor"],
                "volTarget": ver["vol_target"],
            },
            "currentHoldings": cur_holdings,
            "recommendedHoldings": rec_holdings,
            "action": action,
            "backtest": {
                "asOf": bt_v.get("asOf", prev_confirmed_date),
                "ranges": bt_v.get("ranges") or {},
                "yearly": bt_v.get("yearly") or [],
                "recentTrades": bt_v.get("recentTrades") or [],
            },
        })

    # 7. 构造透明诊断视图（第0层牛市外卡 + 三态牛熊周期 + 第一层宽基雷达 + 第二层今日动态行业子池）
    broad_board = build_broad_board(
        feats_live,
        live_idx_use,
        rt_map,
        name_map,
        active_wildcard=active_wildcard_code,
        lookback_days=live_active_lb,
    )
    dynamic_pools = build_dynamic_pool_view(
        feats_live, live_idx_use, live_pool_map, live_corr_lookup, live_avg_m, rt_map, name_map,
        active_wildcard=active_wildcard_code,
    )
    wildcard_payload = {
        "preset": "极简克制版",
        "mode": "只加入不替换",
        "lookback": WILDCARD_LOOKBACK,
        "minRetPct": round(WILDCARD_MIN_RET * 100.0, 1),
        "marginPct": round(WILDCARD_MARGIN * 100.0, 1),
        "freq": "月初首个交易日",
        "evalDate": effective_wc.get("evalDate", prev_confirmed_date),
        "activeCode": active_wildcard_code,
        "activeName": name_map.get(active_wildcard_code, active_wildcard_code) if active_wildcard_code else None,
        "activeReason": effective_wc.get("reason", ""),
        "liveCheck": live_wc_info,
    }

    cost_ms = int((time.time() - t0) * 1000)
    payload = {
        "code": 200,
        "message": "success",
        "data": {
            "meta": {
                "timestamp": now.strftime("%Y-%m-%dT%H:%M:%S+08:00"),
                "quoteDate": live_day_str,
                "quoteTime": quote_time,
                "prevConfirmedDate": prev_confirmed_date,
                "isTradingDay": is_trading_day,
                "inSession": in_session,
                "marketStatus": market_status,
                "dataSource": f"腾讯实时+前复权K线 · {uni_source}",
                "universeCount": len(all_metas),
                "industryCount": len(industry_codes),
                "backtestStart": (bt_data or {}).get("startDate", BACKTEST_START_DATE),
                "backtestAsOf": prev_confirmed_date,
                "backtestNote": "历史回测截至最新已收盘交易日（公网免费接口无多年 14:20 分钟线，按前复权日收盘价近似 14:20 执行，双边万二费率）；已集成第0层牛市非双创宽基外卡（极简克制版·月初评估·只加入不替换）、三态牛熊周期切换（沪深300与创业板双破MA60&MA120全面深熊时第一层全员统一切20日，其余时段全员统一25日）以及第一层 R²≥0.10 / 第二层行业 40日 R²≥0.15 杂波底线；交易日盘中自动按此刻实时价试算，建议每日 14:20 刷新执行。",
                "costMs": cost_ms,
            },
            "regime": regime_info,
            "wildcard": wildcard_payload,
            "versions": versions_out,
            "equityCurve": (bt_data or {}).get("equityCurve") or [],
            "broadBoard": broad_board,
            "dynamicPools": {
                "asOf": prev_confirmed_date,
                "chinext": dynamic_pools["chinext"],
                "kc50": dynamic_pools["kc50"],
                "kc100": dynamic_pools["kc100"],
                "wildcard": dynamic_pools.get("wildcard"),
            },
        },
    }
    print(json.dumps(_sanitize_json(payload), ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
