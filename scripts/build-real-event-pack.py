#!/usr/bin/env python3
"""把真实公告 + 真实日线转换成事件模式案例包（不生成行情）。

输出：
  data/processed/real-event-pack.json   完整审计数据（含来源与计算过程）
  seed/real-event-cases.json            应用直接加载的精简包

复权口径：新浪 scale=240 原始日线 + qfq.js 分红因子，按日期向前复权。
事件窗口：公告日（含）之前 30 个交易日 + 之后 20 个交易日；停牌日不补造。
"""
from __future__ import annotations

import argparse
import datetime as dt
import importlib.util
import json
import re
import statistics
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("collector", ROOT / "scripts" / "collect-real-data.py")
collector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collector)
RAW = collector.RAW
PROCESSED = collector.PROCESSED

PRE_BARS = 30
POST_DAYS = 20
CN_TZ = dt.timezone(dt.timedelta(hours=8))


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def symbol_of(code: str) -> str:
    return collector.sina_symbol(code)


def load_factors(code: str) -> list[dict]:
    path = RAW / "bars" / f"{symbol_of(code)}-qfq.json"
    if path.exists():
        return read_json(path)["data"]
    url = f"https://finance.sina.com.cn/realstock/company/{symbol_of(code)}/qfq.js"
    raw = collector.fetch(url).decode("utf-8", errors="replace")
    match = re.search(r"=\s*(\{.*?\})\s*;?\s*/\*", raw, re.S)
    if not match:
        match = re.search(r"=\s*(\{.*\})", raw, re.S)
    if not match:
        raise ValueError("cannot parse qfq factors")
    payload = json.loads(match.group(1).strip().rstrip(";"))
    factors = payload.get("data") or []
    path.parent.mkdir(parents=True, exist_ok=True)
    collector.save_json(path, {"sourceUrl": url, "downloadedAt": collector.now_iso(), "data": factors})
    return factors


def adjust_bars(code: str) -> list[dict]:
    symbol = symbol_of(code)
    raw_path = RAW / "bars" / f"{symbol}-240.json"
    if not raw_path.exists():
        raise FileNotFoundError(f"缺少 {code} 日线，请先采集")
    raw = read_json(raw_path)
    factors = load_factors(code)
    # qfq 因子以最新日为 1；f 是该除权日之前价格的累乘因子。
    events = sorted(
        [(f["d"], float(f["f"])) for f in factors if re.fullmatch(r"\d{4}-\d{2}-\d{2}", f.get("d", ""))],
        reverse=True,
    )
    out = []
    for b in raw:
        day = b["day"][:10]
        factor = 1.0
        for ex_date, f in events:
            if day < ex_date:
                factor = f
            else:
                break
        out.append({
            "date": day,
            "o": float(b["open"]) * factor,
            "h": float(b["high"]) * factor,
            "l": float(b["low"]) * factor,
            "c": float(b["close"]) * factor,
            "v": float(b["volume"]),
            "factor": factor,
        })
    return out


def public_bar(bar: dict, label: str) -> dict:
    return {
        "d": label,
        "o": round(bar["o"], 2),
        "h": round(bar["h"], 2),
        "l": round(bar["l"], 2),
        "c": round(bar["c"], 2),
        "v": round(bar["v"]),
    }


def pct(a: float, b: float) -> float:
    return round((a / b - 1) * 100, 2)


def extract_bulletins() -> dict[str, list[dict]]:
    result: dict[str, list[dict]] = {}
    for path in sorted((RAW / "cninfo").glob("*.json")):
        if path.name.startswith("_"):
            continue
        try:
            payload = read_json(path)
        except Exception:
            continue
        for item in payload.get("items", []):
            title = item.get("_titlePlain") or re.sub(r"</?em>", "", item.get("announcementTitle") or "")
            code = item.get("secCode")
            if not code or not re.fullmatch(r"\d{6}", code):
                continue
            day = dt.datetime.fromtimestamp(item["announcementTime"] / 1000, CN_TZ).date().isoformat()
            if not re.search(r"(中标|重大合同|签订.*合同|回购|业绩预告|业绩快报)", title):
                continue
            if re.search(r"(终止|取消|失败|未中标|候选人|问询|回复|法律意见|独立董事|股东大会)", title):
                continue
            result.setdefault(code, []).append({
                "announcementId": str(item["announcementId"]),
                "title": title,
                "date": day,
                "time": "公告全文披露（具体时分以巨潮页面为准）",
                "pdfUrl": item.get("_pdfUrl") or "https://static.cninfo.com.cn/" + item["adjunctUrl"],
                "source": "巨潮资讯网",
                "queryFile": path.name,
                "kind": "中标/合同" if "中标" in title or "合同" in title else "回购/业绩",
            })
    for items in result.values():
        items.sort(key=lambda x: x["date"])
    return result


def choose_event_date(items: list[dict], bars: list[dict]) -> tuple[dict, int] | None:
    for item in items:
        # 巨潮时间戳为北京时间当日 00:00（PDF 常于前一晚挂网）。
        # 统一把公告日之后的首个交易日作为可执行 T0，避免使用公告日收盘价造成前视。
        idx = next((i for i, b in enumerate(bars) if b["date"] > item["date"]), None)
        if idx is None or idx < PRE_BARS or idx + POST_DAYS - 1 >= len(bars):
            continue
        pre = bars[idx - PRE_BARS: idx]
        post = bars[idx: idx + POST_DAYS]
        # 原始价与复权价偏差过大的窗口先剔除，防止错误复权因子制造假涨跌。
        raw_by_day = None
        if max(abs(b["factor"] - 1) for b in pre + post) > 0.35:
            continue
        if any(b["c"] <= 0 or b["o"] <= 0 for b in pre + post):
            continue
        # 单日超过 ±21% 且无明显真实事件依据时不自动判错，但记录；这里只剔除异常跳变 >45%。
        jumps = [post[0]["o"] / pre[-1]["c"] - 1] + [post[i]["o"] / post[i - 1]["c"] - 1 for i in range(1, len(post))]
        if any(abs(j) > 0.45 for j in jumps):
            continue
        return item, idx
    return None


def profile_for(code: str) -> dict:
    path = RAW / "profiles" / f"{code}.json"
    if not path.exists():
        market = "SH" if code.startswith("6") else "SZ"
        url = f"https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/PageAjax?code={market}{code}"
        try:
            raw = collector.fetch(url, timeout=30)
            data = json.loads(raw.decode("utf-8"))
            collector.save_json(path, {"sourceUrl": url, "downloadedAt": collector.now_iso(), "data": data})
        except Exception:
            pass
    if path.exists():
        data = read_json(path).get("data", {})
        jb = (data.get("jbzl") or [{}])[0]
        return {
            "name": jb.get("SECURITY_NAME_ABBR") or "",
            "industry": jb.get("EM2016") or jb.get("INDUSTRYCSRC1") or "行业资料待核验",
            "business": re.sub(r"\s+", " ", jb.get("ORG_PROFILE") or "").strip()[:220],
            "source": "东方财富 F10 公司资料",
        }
    return {"name": "", "industry": "行业资料未采集", "business": "公司资料未采集；请以公告与定期报告为准。", "source": None}


def build_candidate(code: str, name: str, role: str, bars: list[dict], idx: int, profile: dict) -> dict:
    pre = bars[idx - PRE_BARS: idx]
    post = bars[idx: idx + POST_DAYS]
    if len(pre) != PRE_BARS or len(post) != POST_DAYS:
        raise ValueError("window incomplete")
    # 公告后首个交易日开盘才可成交；第 20 个交易日收盘结算。
    buy = round(post[0]["o"], 2)
    settle = round(post[-1]["c"], 2)
    return {
        "id": code,
        "code": code,
        "name": name or profile["name"] or code,
        "role": role,
        "industry": profile["industry"],
        "business": profile["business"],
        "exposure": (
            "本公告的直接披露主体；公告事实、合同金额与履约条件请查看原文。"
            if role == "subject" else
            "同行业/同市场对照公司，并非本公告主体；其自身基本面与本公告无直接因果关系。"
        ),
        "risk": "历史行情不代表未来；个股还可能受大盘、行业、财报与流动性等公告外因素影响。",
        "series": {
            "buyPrice": buy,
            "settlePrice": settle,
            "ret5Pct": pct(pre[-1]["c"], pre[-6]["c"]),
            "ret20Pct": pct(pre[-1]["c"], pre[-21]["c"]),
            "postReturnPct": pct(settle, buy),
            "preBars": [public_bar(b, f"T-{PRE_BARS - 1 - i}") for i, b in enumerate(pre)],
            "postBars": [public_bar(b, f"T+{i + 1}") for i, b in enumerate(post)],
        },
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rounds", type=int, default=10)
    ap.add_argument("--per-kind", type=int, default=4, help="每类事件最多选择数量")
    ap.add_argument("--out", default="real-event-cases.json")
    args = ap.parse_args()

    bulletins = extract_bulletins()
    master = read_json(PROCESSED / "security-master.json")["securities"]
    names = {s["code"]: s["name"] for s in master}
    profiles = {}
    for code in bulletins:
        p = profile_for(code)
        if p.get("name") or p.get("source"):
            profiles[code] = p

    events = []
    available_codes = set()
    for code, items in sorted(bulletins.items()):
        try:
            bars = adjust_bars(code)
        except Exception as exc:
            print(f"skip {code}: {exc}")
            continue
        chosen = choose_event_date(items, bars)
        if not chosen:
            continue
        item, idx = chosen
        events.append({"code": code, "bars": bars, "index": idx, "item": item})
        available_codes.add(code)

    # 每个事件日尽量分散，避免 10 轮全是同一天的同类型公告。
    events.sort(key=lambda e: (e["item"]["date"], e["code"]))
    selected = []
    seen_dates = set()
    for e in events:
        if e["item"]["date"] in seen_dates:
            continue
        selected.append(e)
        seen_dates.add(e["item"]["date"])
        if len(selected) >= args.rounds * 3:
            break
    selected = selected[: args.rounds]
    if len(selected) < args.rounds:
        raise SystemExit(f"只找到 {len(selected)} 个合格事件，不足 {args.rounds}")

    # 对照池：优先同行业、日期接近且有完整窗口的真实公司。
    by_industry: dict[str, list[str]] = {}
    for code, p in profiles.items():
        if code in available_codes and p.get("industry") and not p["industry"].startswith("行业"):
            by_industry.setdefault(p["industry"], []).append(code)

    cases = []
    for n, e in enumerate(selected, 1):
        code = e["code"]
        item = e["item"]
        subject_profile = profile_for(code)
        industry = subject_profile["industry"]
        peers = [c for c in by_industry.get(industry, []) if c != code][:2]
        while len(peers) < 2:
            candidate = next((c for c in available_codes if c != code and c not in peers), None)
            if not candidate:
                break
            peers.append(candidate)
        candidates = [build_candidate(code, names.get(code, ""), "subject", e["bars"], e["index"], subject_profile)]
        for peer in peers[:2]:
            try:
                pbars = adjust_bars(peer)
                pidx = next(i for i, b in enumerate(pbars) if b["date"] > item["date"])
                candidates.append(build_candidate(peer, names.get(peer, ""), "peer", pbars, pidx, profile_for(peer)))
            except Exception as exc:
                print(f"peer skip {peer}: {exc}")
        if len(candidates) != 3:
            raise SystemExit(f"{item['announcementId']} 对照数据不足")

        returns = [c["series"]["postReturnPct"] for c in candidates]
        best_i = max(range(3), key=lambda i: returns[i])
        subject_ret = returns[0]
        cases.append({
            "caseId": f"REAL{n:02d}",
            "date": e["bars"][e["index"]]["date"],
            "announcementDate": item["date"],
            "session": "收盘前",
            "time": item["time"],
            "fictional": False,
            "verification": "official_announcement_and_real_daily_bars",
            "news": {
                "title": item["title"],
                "body": (
                    f"巨潮资讯网公开公告：{names.get(code, code)}（{code}）于 {item['date']} 披露《{item['title']}》。"
                    "请先阅读公告原文中的金额、期限、交易对方、审批条件与风险提示，再结合公告前价格位置做判断。"
                ),
                "source": item["source"],
                "announcementId": item["announcementId"],
                "pdfUrl": item["pdfUrl"],
            },
            "hint": {
                "question": "公告事实与市场预期分别是什么？同行业对照公司是否真的受这条消息影响？",
                "detail": "先区分公告主体与对照公司，再看公告前 5/20 日涨幅、波动和成交量。提示只提供分析框架，不暗示最优答案。",
            },
            "marketSummary": None,
            "methodCard": {
                "id": f"RM{n:02d}",
                "name": "真实公告解读：事实、预期与价格反应",
                "when": "先核对公告主体与原文，再判断消息是否已被提前交易；不要把同行业公司的上涨简单归因于本公告。",
                "evidence": (
                    f"本窗口内，公告主体 {names.get(code, code)} 公告后 20 日收益为 {subject_ret:+.2f}%，"
                    f"三个候选中排名第 {sorted(returns, reverse=True).index(subject_ret) + 1}/3；"
                    f"表现最好的是 {candidates[best_i]['name']}（{returns[best_i]:+.2f}%）。"
                    "这是单一历史窗口的事实描述，不构成因果证明。"
                ),
                "risk": "公告后的价格还受市场环境、行业变化和公司其他公告影响；历史样本不能推出未来胜率。",
                "theoryIds": ["volume_price", "ma_trend", "event_risk"],
            },
            "candidates": candidates,
            "dataAudit": {
                "priceSource": "新浪财经前复权日线（原始 OHLCV + 除权因子）",
                "announcementSource": item["pdfUrl"],
                "window": "公告日或之后首个交易日为 T0；前 30 根、后 20 根真实交易日",
                "adjustment": "前复权；原始成交量不调整；缺失交易日不插值",
                "selectedAt": collector.now_iso(),
            },
        })

    pack = {
        "version": "real-cninfo-sina-2026.12.5",
        "fictional": False,
        "notice": (
            "本案例包使用巨潮资讯网公开公告与新浪财经真实历史日线，仅用于历史复盘训练。"
            "公告版权归原披露方；行情可能存在复权/口径差异，使用前请核对原始数据。"
            "不构成投资建议，也不代表公告与股价之间存在确定因果关系。"
        ),
        "rounds": len(cases),
        "days": POST_DAYS,
        "initialEquity": 1000000,
        "cases": cases,
    }
    (PROCESSED / "real-event-pack.json").write_text(
        json.dumps(pack, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    compact = {**pack, "cases": [{**c, "dataAudit": {k: v for k, v in c["dataAudit"].items() if k != "selectedAt"}} for c in cases]}
    out_path = ROOT / "seed" / args.out
    out_path.write_text(json.dumps(compact, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"saved {len(cases)} real cases -> {out_path} ({out_path.stat().st_size/1024:.0f} KiB)")
    for c in cases:
        print(c["caseId"], c["date"], c["news"]["title"][:42], [(x["code"], x["series"]["postReturnPct"]) for x in c["candidates"]])


if __name__ == "__main__":
    main()
