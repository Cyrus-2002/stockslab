#!/usr/bin/env python3
"""真实 A 股数据采集器（仅使用公开接口，不生成任何行情）。

数据源：
- 新浪财经：证券列表、日/分钟 K 线、前复权因子
- 东方财富：上市公司公告列表/正文、公司资料

原始响应保存在 data/raw，采集清单写入 data/processed。支持断点续采。
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import datetime as dt
import json
import os
import random
import sys
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
RAW = DATA / "raw"
PROCESSED = DATA / "processed"
for p in (RAW / "bars", RAW / "profiles", RAW / "announcements", PROCESSED):
    p.mkdir(parents=True, exist_ok=True)

UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"
)
_lock = threading.Lock()
_stats = {"ok": 0, "skip": 0, "fail": 0, "bytes": 0}


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def fetch(url: str, *, retries: int = 4, timeout: int = 35) -> bytes:
    last: Exception | None = None
    for attempt in range(retries):
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": UA,
                "Accept": "application/json,text/plain,*/*",
                "Referer": "https://finance.sina.com.cn/",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as exc:
            last = exc
            sleep = min(12.0, 0.7 * (2**attempt)) + random.random() * 0.4
            time.sleep(sleep)
    # 部分 WAF 会拒绝 Python TLS 指纹；curl 走同一出口但指纹不同，作为兜底。
    try:
        proc = subprocess.run(
            ["curl", "-L", "--silent", "--show-error", "--max-time", str(timeout),
             "-A", UA, "-e", "https://finance.sina.com.cn/", url],
            capture_output=True,
            timeout=timeout + 10,
        )
        if proc.returncode == 0 and proc.stdout:
            return proc.stdout
        last = RuntimeError(f"curl rc={proc.returncode}: {proc.stderr[:200]!r}")
    except Exception as exc:
        last = exc
    raise RuntimeError(f"fetch failed: {url}: {last}")


def save_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, path)


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def sina_symbol(code: str) -> str:
    code = str(code)
    if code.startswith(("6", "9")):
        return "sh" + code
    if code.startswith(("4", "8", "92")):
        return "bj" + code
    return "sz" + code


def collect_master(args) -> dict:
    count_url = (
        "https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/"
        "Market_Center.getHQNodeStockCount?node=hs_a"
    )
    total = int(fetch(count_url).decode().strip().strip('"'))
    page_size = 100
    rows: list[dict] = []
    for page in range(1, total // page_size + 2):
        url = (
            "https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/"
            "Market_Center.getHQNodeData?"
            + urllib.parse.urlencode(
                {"page": page, "num": page_size, "sort": "symbol", "asc": 1, "node": "hs_a", "symbol": "", "_s_r_a": "page"}
            )
        )
        raw = fetch(url)
        batch = json.loads(raw.decode("utf-8"))
        if not batch:
            break
        rows.extend(batch)
        if page % 10 == 0:
            print(f"master page={page} rows={len(rows)}/{total}", flush=True)
        time.sleep(args.delay)
    # 以 symbol 去重，保留交易所与代码；不用规则补造证券。
    by_symbol = {r["symbol"]: r for r in rows if r.get("symbol") and r.get("code") and r.get("name")}
    records = [
        {"symbol": r["symbol"], "code": r["code"], "name": r["name"], "exchange": r["symbol"][:2]}
        for r in sorted(by_symbol.values(), key=lambda x: x["symbol"])
    ]
    payload = {
        "source": "新浪财经 Market_Center.getHQNodeData",
        "sourceUrl": count_url,
        "downloadedAt": now_iso(),
        "reportedCount": total,
        "count": len(records),
        "securities": records,
    }
    save_json(PROCESSED / "security-master.json", payload)
    print(f"master saved: {len(records)} (reported {total})", flush=True)
    return payload


def one_bar(job):
    symbol, scale, datalen, delay, force = job
    path = RAW / "bars" / f"{symbol}-{scale}.json"
    meta_path = RAW / "bars" / f"{symbol}-{scale}.meta.json"
    if path.exists() and not force:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, list) and data:
                with _lock:
                    _stats["skip"] += 1
                return symbol, "skip", len(data)
        except Exception:
            pass
    url = (
        "https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/"
        "CN_MarketData.getKLineData?"
        + urllib.parse.urlencode({"symbol": symbol, "scale": scale, "ma": "no", "datalen": datalen})
    )
    try:
        raw = fetch(url)
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, list):
            raise ValueError("unexpected payload")
        tmp = path.with_suffix(".json.tmp")
        tmp.write_bytes(raw)
        os.replace(tmp, path)
        save_json(
            meta_path,
            {"symbol": symbol, "scale": scale, "sourceUrl": url, "downloadedAt": now_iso(), "rows": len(data), "bytes": len(raw)},
        )
        with _lock:
            _stats["ok"] += 1
            _stats["bytes"] += len(raw)
            n = _stats["ok"]
            if n % 100 == 0:
                print(f"bars ok={n} fail={_stats['fail']} bytes={_stats['bytes']/1e9:.2f}GB last={symbol}/{scale}", flush=True)
        time.sleep(delay)
        return symbol, "ok", len(data)
    except Exception as exc:
        with _lock:
            _stats["fail"] += 1
        print(f"FAIL {symbol}/{scale}: {exc}", file=sys.stderr, flush=True)
        return symbol, "fail", str(exc)


def collect_bars(args) -> None:
    master_path = PROCESSED / "security-master.json"
    if not master_path.exists():
        raise SystemExit("run master first")
    master = load_json(master_path)
    if args.symbols:
        wanted = {s.strip() for s in args.symbols.split(",") if s.strip()}
        symbols = sorted(wanted)
    elif args.codes:
        wanted = {c.strip() for c in args.codes.split(",") if c.strip()}
        symbols = [s["symbol"] for s in master["securities"] if s["code"] in wanted]
    else:
        symbols = [s["symbol"] for s in master["securities"]]
    if args.limit:
        symbols = symbols[: args.limit]
    scales = [s.strip() for s in args.scales.split(",")]
    jobs = [(s, scale, args.datalen, args.delay, args.force) for scale in scales for s in symbols]
    print(f"bars jobs={len(jobs)} workers={args.workers}", flush=True)
    failures = []
    with cf.ThreadPoolExecutor(max_workers=args.workers) as pool:
        for symbol, status, info in pool.map(one_bar, jobs):
            if status == "fail":
                failures.append({"symbol": symbol, "error": info})
    save_json(PROCESSED / f"bar-failures-{int(time.time())}.json", {"failures": failures})
    print(f"done {_stats}; failures={len(failures)}", flush=True)


def collect_profiles(args) -> None:
    codes = [c.strip() for c in args.codes.split(",") if c.strip()]
    for code in codes:
        market = "SH" if code.startswith("6") else "SZ"
        url = f"https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/PageAjax?code={market}{code}"
        path = RAW / "profiles" / f"{code}.json"
        if path.exists() and not args.force:
            continue
        try:
            raw = fetch(url, timeout=30)
            data = json.loads(raw.decode("utf-8"))
            save_json(path, {"sourceUrl": url, "downloadedAt": now_iso(), "data": data})
            jb = (data.get("jbzl") or [{}])[0]
            print(f"profile {code} {jb.get('SECURITY_NAME_ABBR')} {jb.get('EM2016')}", flush=True)
            time.sleep(args.delay)
        except Exception as exc:
            print(f"profile FAIL {code}: {exc}", file=sys.stderr)


def announcement_url(code: str, page: int, page_size: int, begin: str, end: str) -> str:
    q = {
        "sr": -1,
        "page_size": page_size,
        "page_index": page,
        "ann_type": "A",
        "client_source": "web",
        "f_node": 0,
        "s_node": 0,
        "stock_list": code,
        "begin_time": begin,
        "end_time": end,
    }
    return "https://np-anotice-stock.eastmoney.com/api/security/ann?" + urllib.parse.urlencode(q)


def collect_announcements(args) -> None:
    codes = [c.strip() for c in args.codes.split(",") if c.strip()]
    for code in codes:
        out = []
        for page in range(1, args.pages + 1):
            url = announcement_url(code, page, 50, args.begin, args.end)
            try:
                data = json.loads(fetch(url).decode("utf-8"))
                items = (data.get("data") or {}).get("list") or []
                if not items:
                    break
                out.extend(items)
                time.sleep(args.delay)
            except Exception as exc:
                print(f"ann list FAIL {code} p{page}: {exc}", file=sys.stderr)
                break
        path = RAW / "announcements" / f"{code}-{args.begin}-{args.end}.json"
        save_json(path, {"sourceUrl": announcement_url(code, 1, 50, args.begin, args.end), "downloadedAt": now_iso(), "items": out})
        print(f"announcements {code}: {len(out)}", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)

    m = sub.add_parser("master")
    m.add_argument("--delay", type=float, default=0.08)
    m.set_defaults(func=collect_master)

    b = sub.add_parser("bars")
    b.add_argument("--symbols", help="comma separated sina symbols")
    b.add_argument("--codes", help="comma separated 6-digit codes")
    b.add_argument("--scales", default="240")
    b.add_argument("--datalen", type=int, default=6000)
    b.add_argument("--workers", type=int, default=5)
    b.add_argument("--delay", type=float, default=0.04)
    b.add_argument("--limit", type=int, default=0)
    b.add_argument("--force", action="store_true")
    b.set_defaults(func=collect_bars)

    p = sub.add_parser("profiles")
    p.add_argument("--codes", required=True)
    p.add_argument("--delay", type=float, default=0.12)
    p.add_argument("--force", action="store_true")
    p.set_defaults(func=collect_profiles)

    a = sub.add_parser("announcements")
    a.add_argument("--codes", required=True)
    a.add_argument("--begin", default="2023-01-01")
    a.add_argument("--end", default="2026-12-05")
    a.add_argument("--pages", type=int, default=4)
    a.add_argument("--delay", type=float, default=0.12)
    a.set_defaults(func=collect_announcements)

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
