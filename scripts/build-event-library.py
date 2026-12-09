#!/usr/bin/env python3
"""构建可抽取的真实公告事件库。

数据全部来自已缓存的巨潮公告、新浪日线与复权因子、东方财富公司资料。
不生成行情，不根据结果倒推案例；只有窗口完整且通过异常价格检查的公告才入库。

用法：
  python3 scripts/build-event-library.py --target 48
  python3 scripts/build-event-library.py --target 48 --no-pdf

输出：
  seed/real-event-cases.json
  data/processed/real-event-pack.json（含生成审计，不进入部署包）
"""
from __future__ import annotations

import argparse
import datetime as dt
import importlib.util
import json
import re
import statistics
import subprocess
import time
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("legacy_builder", ROOT / "scripts" / "build-real-event-pack.py")
legacy = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(legacy)
collector = legacy.collector
RAW = legacy.RAW
PROCESSED = legacy.PROCESSED
PRE_BARS = legacy.PRE_BARS
POST_DAYS = legacy.POST_DAYS
CN_TZ = legacy.CN_TZ

EVENT_RULES = [
    ("earnings", re.compile(r"(业绩预告|业绩快报)"), re.compile(r"(问询|回复|更正|补充|延期|说明|专项|审计|保荐|独立财务)")),
    ("buyback", re.compile(r"(回购股份|回购公司股份|集中竞价.*回购|回购报告书)"), re.compile(r"(注销|限制性股票|股权激励|价格上限|前十名|法律意见|财务顾问|进展|已回购|H股|通知债权人|减资|用途|表决|股东大会|督导|核查)")),
    ("contract", re.compile(r"(重大合同|销售合同|经营合同|签订.*合同|签署.*合同)"), re.compile(r"(拟签订|拟签署|中标候选人|预中标|问询|回复|法律意见|核查意见|更正|终止|取消|失败|进展|履约能力|延期|框架协议|战略合作)")),
    ("award", re.compile(r"(中标|收到中标通知书|取得中标通知书)"), re.compile(r"(候选人|预中标|拟中标|未中标|终止|取消|失败|问询|回复|法律意见|独立董事|股东大会|更正|补充|公示|进展|框架协议|联合体)")),
]
BAD_TITLE = re.compile(r"(法律意见|核查意见|独立财务|保荐|审计报告|问询函|回复|更正公告|补充公告|延期|股东大会|董事会决议|前十大股东|权益分派|股权激励|限制性股票|通知债权人|减资|督导|说明公告|管理制度|法律审查制度|提议回购|风险提示.*终止)")


def plain_title(item: dict) -> str:
    return item.get("_titlePlain") or re.sub(r"</?em>", "", item.get("announcementTitle") or "")


def event_kind(title: str) -> str | None:
    for kind, pattern, excluded in EVENT_RULES:
        if pattern.search(title) and not excluded.search(title) and not BAD_TITLE.search(title):
            return kind
    return None


def kind_label(kind: str) -> str:
    return {"award": "项目中标", "contract": "重大合同", "buyback": "股份回购", "earnings": "业绩预告"}[kind]


def announcement_date(item: dict) -> str:
    return dt.datetime.fromtimestamp(item["announcementTime"] / 1000, CN_TZ).date().isoformat()


def load_announcements() -> dict[str, list[dict]]:
    grouped: dict[str, list[dict]] = defaultdict(list)
    seen: set[str] = set()
    for path in sorted((RAW / "cninfo").glob("*.json")):
        if path.name.startswith("_") or "--" in path.name:
            continue
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        for item in payload.get("items", []):
            code = item.get("secCode") or ""
            ann_id = str(item.get("announcementId") or "")
            if not re.fullmatch(r"\d{6}", code) or not ann_id or ann_id in seen:
                continue
            title = plain_title(item)
            kind = event_kind(title)
            if not kind:
                continue
            seen.add(ann_id)
            grouped[code].append({
                "announcementId": ann_id,
                "title": title,
                "date": announcement_date(item),
                "pdfUrl": item.get("_pdfUrl") or "https://static.cninfo.com.cn/" + item["adjunctUrl"],
                "source": "巨潮资讯网",
                "kind": kind,
                "queryFile": path.name,
            })
    for items in grouped.values():
        items.sort(key=lambda x: (x["date"], x["announcementId"]))
    return grouped


def safe_filename(url: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", url.rsplit("/", 1)[-1])


def extract_pdf_text(item: dict, use_pdf: bool) -> str:
    if not use_pdf:
        return ""
    cache = RAW / "cninfo" / "text"
    cache.mkdir(parents=True, exist_ok=True)
    ann_id = item["announcementId"]
    txt_path = cache / f"{ann_id}.txt"
    if txt_path.exists():
        return txt_path.read_text(encoding="utf-8", errors="replace")
    pdf_path = cache / f"{ann_id}.pdf"
    try:
        if not pdf_path.exists() or pdf_path.stat().st_size < 1000:
            subprocess.run([
                "curl", "-L", "--silent", "--show-error", "--max-time", "40",
                "-A", collector.UA, item["pdfUrl"], "-o", str(pdf_path),
            ], check=True, timeout=50)
        proc = subprocess.run([
            "pdftotext", "-f", "1", "-l", "3", "-enc", "UTF-8", str(pdf_path), "-",
        ], capture_output=True, timeout=25)
        text = proc.stdout.decode("utf-8", errors="replace") if proc.returncode == 0 else ""
        text = re.sub(r"[ \t\r\f\v]+", " ", text)
        text = re.sub(r"\n{2,}", "\n", text).strip()
        if text:
            txt_path.write_text(text, encoding="utf-8")
        return text
    except Exception:
        return ""


def clean_excerpt(text: str, kind: str) -> str:
    if not text:
        return ""
    lines = [re.sub(r"\s+", " ", line).strip() for line in text.splitlines()]
    lines = [line for line in lines if line and not re.fullmatch(r"[\d\s./:：-]+", line)]
    # PDF 换行常把一句话拆开；先合并，再按句号/分号切回完整句。
    joined = " ".join(lines)
    sentences = [s.strip(" 。；;") for s in re.split(r"(?<=[。；;])", joined)]
    # 优先选取含具体金额、比例或业绩区间的正文句，避开董事会保证、审计说明与套话。
    key = re.compile(r"(万元|亿元|元|%|营业收入|净利润|合同金额|中标金额|回购金额|同比增长|同比下降|扭亏为盈)")
    skip = re.compile(r"(保证信息披露|真实、准确、完整|特此公告|敬请广大投资者|证券代码|证券简称|公告编号|本公司及|未经会计师事务所审计|不存在重大分歧|业绩预告期间|股东大会|董事会审议|回购股份的种类|风险提示|不确定性|法律审查制度|有利于进一步|积极影响)")
    candidates = []
    for line in sentences:
        if 24 <= len(line) <= 420 and key.search(line) and not skip.search(line):
            score = 0
            if re.search(r"\d[\d,.]*\s*(万元|亿元|元)", line): score += 4
            if re.search(r"\d+(?:\.\d+)?%", line): score += 3
            if re.search(r"(中标|合同|回购|营业收入|净利润|归属于)", line): score += 2
            if re.search(r"(风险|不确定|履约能力|审批|问询)", line): score -= 2
            candidates.append((score, line))
    candidates.sort(key=lambda x: x[0], reverse=True)
    if not candidates or candidates[0][0] < 3:
        return ""
    picked = [line for _, line in candidates[:2]]
    excerpt = " ".join(picked)
    excerpt = re.sub(r"\s+", " ", excerpt).strip()
    return excerpt[:520]


def market_of(code: str) -> str:
    if code.startswith("6"):
        return "SH"
    if code.startswith(("4", "8", "92")):
        return "BJ"
    return "SZ"


def profile_for(code: str) -> dict:
    path = RAW / "profiles" / f"{code}.json"
    if not path.exists():
        url = f"https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/PageAjax?code={market_of(code)}{code}"
        try:
            raw = collector.fetch(url, timeout=25, retries=2)
            data = json.loads(raw.decode("utf-8"))
            collector.save_json(path, {"sourceUrl": url, "downloadedAt": collector.now_iso(), "data": data})
        except Exception:
            pass
    if path.exists():
        try:
            data = json.loads(path.read_text(encoding="utf-8")).get("data", {})
            jb = (data.get("jbzl") or [{}])[0]
            industry = jb.get("EM2016") or jb.get("INDUSTRYCSRC1") or "行业资料待核验"
            business = re.sub(r"\s+", " ", jb.get("ORG_PROFILE") or "").strip()[:220]
            return {
                "name": jb.get("SECURITY_NAME_ABBR") or "",
                "industry": industry,
                "business": business,
                "source": "东方财富 F10 公司资料",
            }
        except Exception:
            pass
    return {"name": "", "industry": "行业资料未采集", "business": "公司资料未采集；请以公告与定期报告为准。", "source": None}


def load_adjusted_bars(code: str, max_age_days: int = 400) -> list[dict]:
    # 复用旧实现；它会按需补齐 qfq 因子。
    return legacy.adjust_bars(code)


def choose_window(items: list[dict], bars: list[dict]) -> tuple[dict, int] | None:
    for item in items:
        idx = next((i for i, b in enumerate(bars) if b["date"] > item["date"]), None)
        if idx is None or idx < PRE_BARS or idx + POST_DAYS - 1 >= len(bars):
            continue
        pre = bars[idx - PRE_BARS:idx]
        post = bars[idx:idx + POST_DAYS]
        if max(abs(b["factor"] - 1) for b in pre + post) > 0.35:
            continue
        if any(b["c"] <= 0 or b["o"] <= 0 for b in pre + post):
            continue
        # 成交量长期为 0 的窗口不可交易，不能作为训练样本。
        if sum(1 for b in post if b["v"] > 0) < POST_DAYS - 2:
            continue
        jumps = [post[0]["o"] / pre[-1]["c"] - 1]
        jumps += [post[i]["o"] / post[i - 1]["c"] - 1 for i in range(1, len(post))]
        if any(abs(j) > 0.45 for j in jumps):
            continue
        return item, idx
    return None


def volatility(bars: list[dict], idx: int) -> float:
    closes = [b["c"] for b in bars[max(0, idx - 20):idx]]
    rets = [closes[i] / closes[i - 1] - 1 for i in range(1, len(closes)) if closes[i - 1] > 0]
    return statistics.pstdev(rets) if len(rets) > 1 else 9


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", type=int, default=48)
    ap.add_argument("--per-kind", type=int, default=16)
    ap.add_argument("--per-year", type=int, default=18)
    ap.add_argument("--no-pdf", action="store_true")
    ap.add_argument("--out", default="real-event-cases.json")
    args = ap.parse_args()

    announcements = load_announcements()
    master = json.loads((PROCESSED / "security-master.json").read_text(encoding="utf-8"))["securities"]
    names = {s["code"]: s["name"] for s in master}
    print(f"eligible announcements: {sum(len(v) for v in announcements.values())}, codes={len(announcements)}")

    events = []
    bars_cache: dict[str, list[dict]] = {}
    for code, items in sorted(announcements.items()):
        try:
            bars = load_adjusted_bars(code)
            chosen = choose_window(items, bars)
            if not chosen:
                continue
            item, idx = chosen
            bars_cache[code] = bars
            events.append({"code": code, "bars": bars, "index": idx, "item": item})
        except Exception as exc:
            print(f"skip {code}: {str(exc)[:140]}", flush=True)
    print(f"usable subject windows: {len(events)}", flush=True)

    # 按“年份 × 事件类型”分层轮转，避免某一年或某一种公告占满案例库。
    strata = defaultdict(list)
    for e in events:
        strata[(e["item"]["date"][:4], e["item"]["kind"])].append(e)
    for rows in strata.values():
        rows.sort(key=lambda e: (e["item"]["date"], e["code"]), reverse=True)
    keys = sorted(strata)
    cursors = {key: 0 for key in keys}
    selected = []
    seen_codes = set()
    per_day = Counter()
    per_kind = Counter()
    per_year = Counter()
    day_limit = 2
    while len(selected) < args.target:
        progressed = False
        for key in keys:
            if len(selected) >= args.target:
                break
            year, kind = key
            if per_kind[kind] >= args.per_kind or per_year[year] >= args.per_year:
                continue
            rows = strata[key]
            while cursors[key] < len(rows):
                e = rows[cursors[key]]
                cursors[key] += 1
                code = e["code"]
                day = e["item"]["date"]
                if code in seen_codes or per_day[day] >= day_limit:
                    continue
                selected.append(e)
                seen_codes.add(code)
                per_day[day] += 1
                per_kind[kind] += 1
                per_year[year] += 1
                progressed = True
                break
        if not progressed:
            break
    if len(selected) < 20:
        raise SystemExit(f"合格事件仅 {len(selected)}，不足以构建多样事件库")
    selected.sort(key=lambda e: (e["item"]["date"], e["code"]))

    # 预取资料与对照池。对照只使用有真实完整窗口的公司。
    profiles = {}
    for code in list(bars_cache):
        profiles[code] = profile_for(code)
    available = sorted(bars_cache)
    by_industry = defaultdict(list)
    for code in available:
        industry = profiles.get(code, {}).get("industry") or ""
        if industry and not industry.startswith("行业"):
            by_industry[industry].append(code)

    cases = []
    for n, e in enumerate(selected, 1):
        code = e["code"]
        item = e["item"]
        subject_profile = profiles[code]
        industry = subject_profile["industry"]
        peers = []
        peer_relation = {}
        for peer in by_industry.get(industry, []):
            if peer != code and peer not in peers:
                peers.append(peer)
                peer_relation[peer] = "industry"
            if len(peers) >= 2:
                break
        # 同行业不足时，用时间接近的真实公司补位，并明确标注为市场对照。
        if len(peers) < 2:
            candidates = sorted(
                (c for c in available if c != code and c not in peers),
                key=lambda c: abs(volatility(bars_cache[c], next(i for i, b in enumerate(bars_cache[c]) if b["date"] > item["date"])) - volatility(e["bars"], e["index"])),
            )
            for peer in candidates:
                peers.append(peer)
                peer_relation[peer] = "market"
                if len(peers) >= 2:
                    break

        candidates = [legacy.build_candidate(code, names.get(code, ""), "subject", e["bars"], e["index"], subject_profile)]
        for peer in peers[:2]:
            pbars = bars_cache[peer]
            pidx = next(i for i, b in enumerate(pbars) if b["date"] > item["date"])
            relation = peer_relation.get(peer, "market")
            profile = profiles[peer]
            cand = legacy.build_candidate(peer, names.get(peer, ""), "peer", pbars, pidx, profile)
            cand["peerKind"] = relation
            cand["exposure"] = (
                f"同行业对照公司（{industry}），并非本公告主体；其自身走势不能直接归因于本公告。"
                if relation == "industry" else
                "跨行业市场对照公司，并非本公告主体；仅用于比较同一历史窗口的价格表现。"
            )
            candidates.append(cand)
        if len(candidates) != 3:
            print(f"skip {code}: peers insufficient")
            continue

        text = extract_pdf_text(item, not args.no_pdf)
        excerpt = clean_excerpt(text, item["kind"])
        returns = [c["series"]["postReturnPct"] for c in candidates]
        best_i = max(range(3), key=lambda i: returns[i])
        subject_ret = returns[0]
        rank = sorted(returns, reverse=True).index(subject_ret) + 1
        kind = item["kind"]
        case_id = f"REAL{n:03d}"
        cases.append({
            "caseId": case_id,
            "legacyCaseId": None,
            "eventType": kind,
            "eventTypeLabel": kind_label(kind),
            "date": e["bars"][e["index"]]["date"],
            "announcementDate": item["date"],
            "session": "收盘前",
            "time": item["time"] if "time" in item else "公告全文披露（具体时分以巨潮页面为准）",
            "fictional": False,
            "verification": "official_announcement_and_real_daily_bars",
            "news": {
                "title": item["title"],
                "body": (
                    f"巨潮资讯网公开公告：{names.get(code, code)}（{code}）于 {item['date']} 披露《{item['title']}》。"
                    "以下事实摘句来自公告原文；请结合金额、期限、审批条件与风险提示判断，不要只看标题。"
                ),
                "source": item["source"],
                "announcementId": item["announcementId"],
                "pdfUrl": item["pdfUrl"],
                "excerpt": excerpt,
                "excerptNote": "PDF 原文前 3 页自动提取，可能存在换行或表格识别误差；请以公告原文为准。" if excerpt else "",
            },
            "hint": {
                "question": f"这条{kind_label(kind)}信息中，哪些是已披露事实，哪些仍待兑现？",
                "detail": "先看公告事实与规模，再看公告前 5/20 日涨跌和量能是否已提前反映。最后比较同窗口对照公司，避免把行业或市场共同波动归因于这条公告。提示不暗示应该买入哪一只。",
            },
            "marketSummary": None,
            "methodCard": {
                "id": f"RM{n:03d}",
                "name": f"{kind_label(kind)}公告：事实、预期与价格反应",
                "when": "先核对公告主体和原文，区分已发生事实、后续条件与风险；再观察公告前价格是否已提前反应。",
                "evidence": (
                    f"本窗口内，公告主体 {names.get(code, code)} 公告后 20 日收益为 {subject_ret:+.2f}%，"
                    f"三个候选中排名第 {rank}/3；表现最好的是 {candidates[best_i]['name']}（{returns[best_i]:+.2f}%）。"
                    "这是单一历史窗口的事实描述，不构成因果证明。"
                ),
                "risk": "公告后的价格还受市场环境、行业变化、公司其他公告与流动性影响；历史样本不能推出未来胜率。",
                "theoryIds": ["volume_price", "ma_trend", "event_risk"],
            },
            "candidates": candidates,
            "dataAudit": {
                "priceSource": "新浪财经前复权日线（原始 OHLCV + 除权因子）",
                "announcementSource": item["pdfUrl"],
                "profileSource": subject_profile.get("source") or "公司资料待核验",
                "window": "公告日之后首个交易日为 T+1；T+1 开盘买入，T+20 收盘结算；公告前保留 30 根日 K",
                "adjustment": "前复权；原始成交量不调整；缺失交易日不插值",
                "selectedAt": collector.now_iso(),
            },
        })

    # 公告编号是稳定主键；以后新增/重排案例不会让旧对局的 caseIds 指向另一条公告。
    cases.sort(key=lambda c: (c["announcementDate"], c["candidates"][0]["code"]))
    for case in cases:
        ann_id = case["news"]["announcementId"]
        case["caseId"] = f"REAL-{ann_id}"
        case["methodCard"]["id"] = f"RM-{ann_id}"

    pack = {
        "version": "real-event-library-2026.12.5",
        "fictional": False,
        "notice": (
            "本案例库使用巨潮资讯网公开公告、新浪财经真实历史日线及东方财富公司资料，仅用于历史复盘训练。"
            "公告版权归原披露方；行情可能存在复权、停牌或口径差异，使用前请核对原始数据。"
            "每局从合格案例中抽取 10 个并保存 caseId，不代表未来收益，也不证明公告与股价存在确定因果关系。"
        ),
        "rounds": len(cases),
        "roundsPerGame": 10,
        "days": POST_DAYS,
        "initialEquity": 1000000,
        "eventTypes": dict(Counter(c["eventType"] for c in cases)),
        "cases": cases,
    }
    (PROCESSED / "real-event-pack.json").write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding="utf-8")
    compact = {**pack, "cases": [{**c, "dataAudit": {k: v for k, v in c["dataAudit"].items() if k != "selectedAt"}} for c in cases]}
    out = ROOT / "seed" / args.out
    out.write_text(json.dumps(compact, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"saved {len(cases)} cases, types={pack['eventTypes']}, {out.stat().st_size/1e6:.2f} MB -> {out}")
    for c in cases:
        print(c["caseId"], c["announcementDate"], c["eventType"], c["candidates"][0]["code"], c["news"]["title"][:42], "excerpt", len(c["news"]["excerpt"]))


if __name__ == "__main__":
    main()
