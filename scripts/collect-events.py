#!/usr/bin/env python3
"""从真实公告中筛选可训练事件，并缓存公告正文。

只保留：A股单一主体、标题明确、发生在历史行情覆盖区间的公告。
不根据标题推断涨跌，不生成虚构的业务关系。
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import time
import urllib.parse
import sys
from pathlib import Path

import importlib.util

_spec = importlib.util.spec_from_file_location(
    "collect_real_data", Path(__file__).with_name("collect-real-data.py")
)
_collector = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_collector)
RAW = _collector.RAW
fetch = _collector.fetch
now_iso = _collector.now_iso
save_json = _collector.save_json

CANDIDATE_TYPES = re.compile(
    r"(重大合同|中标|签订.*合同|业绩预告|业绩快报|回购|增持|减持|"
    r"利润分配|分红|股权激励|收购|出售资产|资产重组|对外投资|"
    r"停产|召回|立案调查|行政处罚|监管措施|风险提示|"
    r"产品.*(注册|获批|批准)|获批.*上市|药品.*中标|"
    r"涨价|降价|订单|合作框架|战略协议)"
)
EXCLUDE_TYPES = re.compile(
    r"(股东大会|董事会|监事会|独立董事|法律意见|审计报告|招股说明书|"
    r"问询函.*回复|回复.*问询函|保荐|持续督导|章程|制度|"
    r"投资者关系|调研|述职|辞职|聘任|换届|会议决议|通知|"
    r"可转债.*发行公告|发行结果|摇号|中签|上市公告书)"
)


def list_url(page: int, page_size: int, begin: str, end: str, keyword: str = "") -> str:
    q = {
        "sr": -1,
        "page_size": page_size,
        "page_index": page,
        "ann_type": "A",
        "client_source": "web",
        "f_node": 0,
        "s_node": 0,
        "begin_time": begin,
        "end_time": end,
    }
    if keyword:
        q["searchkey"] = keyword
    return "https://np-anotice-stock.eastmoney.com/api/security/ann?" + urllib.parse.urlencode(q)


def clean_text(text: str) -> str:
    text = text.replace("\r", "\n").replace("\u3000", " ")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--begin", default="2023-01-01")
    ap.add_argument("--end", default="2025-12-31")
    ap.add_argument("--pages", type=int, default=20)
    ap.add_argument("--page-size", type=int, default=50)
    ap.add_argument("--keyword", default="")
    ap.add_argument("--fetch-content", action="store_true")
    ap.add_argument("--max-content", type=int, default=100)
    ap.add_argument("--delay", type=float, default=0.12)
    args = ap.parse_args()

    out_dir = RAW / "announcements" / "search"
    out_dir.mkdir(parents=True, exist_ok=True)
    all_items = {}
    for page in range(1, args.pages + 1):
        url = list_url(page, args.page_size, args.begin, args.end, args.keyword)
        try:
            data = json.loads(fetch(url).decode("utf-8"))
            result = data.get("data") or {}
            items = result.get("list") or []
            total = result.get("total_hits")
        except Exception as exc:
            print(f"page {page} failed: {exc}")
            break
        if not items:
            break
        for item in items:
            codes = [c for c in item.get("codes") or [] if re.fullmatch(r"\d{6}", c.get("stock_code", ""))]
            if len(codes) != 1:
                continue
            title = re.sub(r"^[^:：]{1,12}[:：]", "", item.get("title", "")).strip()
            if not CANDIDATE_TYPES.search(title) or EXCLUDE_TYPES.search(title):
                continue
            item["_normalized"] = {"code": codes[0]["stock_code"], "name": codes[0].get("short_name"), "cleanTitle": title}
            all_items[item["art_code"]] = item
        print(f"page {page}/{args.pages} got={len(items)} candidates={len(all_items)} total={total}", flush=True)
        if len(items) < args.page_size:
            break
        time.sleep(args.delay)

    stamp = f"{args.begin}-{args.end}-{args.keyword or 'all'}"
    save_json(out_dir / f"candidates-{stamp}.json", {"source": "东方财富公告", "downloadedAt": now_iso(), "items": list(all_items.values())})
    print(f"saved {len(all_items)} filtered announcements")

    if args.fetch_content:
        chosen = list(all_items.values())[: args.max_content]
        content_dir = RAW / "announcements" / "content"
        content_dir.mkdir(parents=True, exist_ok=True)
        for i, item in enumerate(chosen):
            art = item["art_code"]
            path = content_dir / f"{art}.json"
            if path.exists():
                continue
            url = f"https://np-cnotice-stock.eastmoney.com/api/content/ann?art_code={art}&client_source=web&page_index=1"
            try:
                data = json.loads(fetch(url).decode("utf-8"))
                content = clean_text((data.get("data") or {}).get("notice_content") or "")
                if len(content) < 80:
                    continue
                save_json(path, {"artCode": art, "sourceUrl": url, "downloadedAt": now_iso(), "content": content, "raw": data.get("data")})
                print(f"content {i+1}/{len(chosen)} {art} chars={len(content)}", flush=True)
                time.sleep(args.delay)
            except Exception as exc:
                print(f"content FAIL {art}: {exc}")


if __name__ == "__main__":
    main()
