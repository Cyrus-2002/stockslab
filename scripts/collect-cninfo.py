#!/usr/bin/env python3
"""巨潮资讯网官方公告检索与原文缓存。

仅收集公开公告；每条保留 announcementId、证券代码、公告时间、PDF URL。
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import random
import re
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data" / "raw" / "cninfo"
OUT.mkdir(parents=True, exist_ok=True)
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36"


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def post_query(page: int, size: int, begin: str, end: str, keyword: str, column: str = "szse") -> dict:
    data = {
        "pageNum": page,
        "pageSize": size,
        "column": column,
        "tabName": "fulltext",
        "plate": "",
        "stock": "",
        "searchkey": keyword,
        "secid": "",
        "category": "",
        "trade": "",
        "seDate": f"{begin}~{end}",
        "sortName": "",
        "sortType": "",
        "isHLtitle": "true",
    }
    args = [
        "curl", "-L", "--silent", "--show-error", "--max-time", "40",
        "https://www.cninfo.com.cn/new/hisAnnouncement/query",
        "-H", f"User-Agent: {UA}",
        "-H", "Accept: application/json, text/javascript, */*; q=0.01",
        "-H", "X-Requested-With: XMLHttpRequest",
        "-H", "Referer: https://www.cninfo.com.cn/new/commonUrl?url=disclosure/list/notice",
        "-H", "Content-Type: application/x-www-form-urlencoded; charset=UTF-8",
        "--data", "&".join(f"{k}={__import__('urllib.parse', fromlist=['quote']).quote(str(v))}" for k, v in data.items()),
    ]
    last = None
    for attempt in range(4):
        proc = subprocess.run(args, capture_output=True, timeout=55)
        try:
            payload = json.loads(proc.stdout.decode("utf-8"))
            if isinstance(payload, dict):
                return payload
            last = RuntimeError("not an object")
        except Exception as exc:
            last = RuntimeError(f"rc={proc.returncode} {exc} {proc.stdout[:100]!r} {proc.stderr[:100]!r}")
        time.sleep(1.5 * (attempt + 1) + random.random())
    raise RuntimeError(f"cninfo query failed: {last}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--begin", required=True)
    ap.add_argument("--end", required=True)
    ap.add_argument("--keyword", default="中标")
    ap.add_argument("--pages", type=int, default=5)
    ap.add_argument("--page-size", type=int, default=30)
    ap.add_argument("--column", default="szse", help="szse 同时覆盖沪深公告检索")
    ap.add_argument("--delay", type=float, default=0.8)
    ap.add_argument("--out", default="")
    args = ap.parse_args()

    all_items = {}
    total = None
    for page in range(1, args.pages + 1):
        data = post_query(page, args.page_size, args.begin, args.end, args.keyword, args.column)
        anns = data.get("announcements") or []
        total = data.get("totalAnnouncement")
        if not anns:
            break
        for item in anns:
            code = item.get("secCode") or ""
            if not re.fullmatch(r"\d{6}", code):
                continue
            title = re.sub(r"</?em>", "", item.get("announcementTitle") or "")
            if not re.search(r"(中标|签订|重大合同|回购|业绩预告|增持|收购|对外投资)", title):
                continue
            item["_titlePlain"] = title
            item["_pdfUrl"] = "https://static.cninfo.com.cn/" + item["adjunctUrl"]
            all_items[str(item["announcementId"])] = item
        print(f"page={page} got={len(anns)} kept={len(all_items)} total={total}", flush=True)
        if len(anns) < args.page_size:
            break
        time.sleep(args.delay)

    stamp = args.out or f"{args.keyword}-{args.begin}-{args.end}.json"
    path = OUT / stamp
    path.write_text(json.dumps({
        "source": "巨潮资讯网",
        "query": vars(args),
        "downloadedAt": now_iso(),
        "reportedTotal": total,
        "count": len(all_items),
        "items": list(all_items.values()),
    }, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"saved {len(all_items)} -> {path}")


if __name__ == "__main__":
    main()
