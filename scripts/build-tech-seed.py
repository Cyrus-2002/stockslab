#!/usr/bin/env python3
"""把已采集的真实日线导出为技术模式匿名回放种子。

只选取训练样本，不把全市场 13GB 原始数据塞进部署包。
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("pack", ROOT / "scripts" / "build-real-event-pack.py")
pack = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pack)

# 已通过公告/公司资料核验的标的 + 少量高流动性公司；均必须存在于真实证券主数据。
CODES = [
    "300040", "002431", "600481", "002090", "603686", "300712", "002771", "002061",
    "002346", "002200", "600519", "000001", "601318", "000858", "600036", "300750",
    "601899", "600030", "000333", "002594", "600900", "601012", "600276", "000651",
]


def main() -> None:
    master = json.loads((pack.PROCESSED / "security-master.json").read_text(encoding="utf-8"))["securities"]
    names = {s["code"]: s["name"] for s in master}
    series = []
    for code in CODES:
        try:
            bars = [b for b in pack.adjust_bars(code) if "2019-01-01" <= b["date"] <= "2026-12-04"]
            if len(bars) < 300:
                print(f"skip {code}: only {len(bars)} bars")
                continue
            series.append({
                "symbol": code,
                "name": names.get(code, code),
                "market": "CN-A",
                "startDate": bars[0]["date"],
                "endDate": bars[-1]["date"],
                "barsCount": len(bars),
                "bars": [{"d": b["date"], "o": round(b["o"], 2), "h": round(b["h"], 2), "l": round(b["l"], 2), "c": round(b["c"], 2), "v": round(b["v"])} for b in bars],
                "note": "新浪财经真实日 K，前复权；匿名回放时仅等比缩放价格，不改变收益率。",
                "source": "新浪财经",
            })
            print(f"ok {code} {names.get(code)} {len(bars)}")
        except Exception as exc:
            print(f"skip {code}: {exc}")
    payload = {
        "generatedAt": pack.collector.now_iso(),
        "fictional": False,
        "source": "新浪财经真实日 K + qfq 前复权因子",
        "series": series,
    }
    out = ROOT / "seed" / "historical-samples.json"
    out.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"saved {len(series)} series, {out.stat().st_size/1e6:.1f} MB -> {out}")


if __name__ == "__main__":
    main()
