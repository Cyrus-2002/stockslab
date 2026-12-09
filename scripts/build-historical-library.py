#!/usr/bin/env python3
"""从本地真实日线库构建更大的技术模式匿名回放池。

不请求或生成任何模拟 K 线；只做筛选、前复权与压缩。
为控制部署包体积，每只证券保留最近约 6 年、最多 1500 根日线。
"""
from __future__ import annotations

import importlib.util
import json
import statistics
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("event_builder", ROOT / "scripts" / "build-real-event-pack.py")
builder = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(builder)

TARGET = 120
MAX_BARS = 1500
START_DATE = "2019-01-01"
END_DATE = "2026-12-04"


def liquidity_score(bars: list[dict]) -> float:
    recent = bars[-60:]
    amounts = [b["c"] * b["v"] for b in recent if b["v"] > 0]
    return statistics.median(amounts) if amounts else 0


def main() -> None:
    master = json.loads((builder.PROCESSED / "security-master.json").read_text(encoding="utf-8"))["securities"]
    names = {s["code"]: s["name"] for s in master}
    candidates = []
    for s in master:
        code = s["code"]
        if not code.startswith(("0", "3", "6")):
            continue
        path = builder.RAW / "bars" / f"{builder.symbol_of(code)}-240.json"
        if not path.exists():
            continue
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if len(raw) < 500:
                continue
            recent = raw[-60:]
            if sum(1 for b in recent if float(b.get("volume") or 0) > 0) < 45:
                continue
            score = liquidity_score([{"c": float(b["close"]), "v": float(b["volume"])} for b in recent])
            if score <= 0:
                continue
            candidates.append((score, code))
        except Exception:
            continue

    candidates.sort(reverse=True)
    # 流动性优先，同时保留原有事件主体，避免技术与事件数据完全脱节。
    preferred = [
        "300040", "002431", "600481", "002090", "603686", "300712", "002771", "002061",
        "002346", "002200", "600519", "000001", "601318", "000858", "600036", "300750",
        "601899", "600030", "000333", "002594", "600900", "601012", "600276", "000651",
    ]
    ordered = []
    seen = set()
    for code in preferred + [code for _, code in candidates]:
        if code not in seen:
            ordered.append(code)
            seen.add(code)

    series = []
    failures = []
    for code in ordered:
        if len(series) >= TARGET:
            break
        try:
            bars = [b for b in builder.adjust_bars(code) if START_DATE <= b["date"] <= END_DATE]
            if len(bars) < 300:
                continue
            # 排除复权因子异常窗口；不修改真实 OHLC 关系。
            if max(abs(b["factor"] - 1) for b in bars[-250:]) > 0.65:
                continue
            bars = bars[-MAX_BARS:]
            if len(bars) < 300:
                continue
            series.append({
                "symbol": code,
                "name": names.get(code, code),
                "market": "CN-A",
                "startDate": bars[0]["date"],
                "endDate": bars[-1]["date"],
                "barsCount": len(bars),
                "bars": [{
                    "d": b["date"],
                    "o": round(b["o"], 2),
                    "h": round(b["h"], 2),
                    "l": round(b["l"], 2),
                    "c": round(b["c"], 2),
                    "v": round(b["v"]),
                } for b in bars],
                "note": "新浪财经真实日 K，前复权；匿名回放时仅等比缩放价格，不改变收益率。",
                "source": "新浪财经",
            })
            print(f"ok {len(series):03d} {code} {names.get(code)} {len(bars)}", flush=True)
        except Exception as exc:
            failures.append({"code": code, "error": str(exc)[:160]})
            print(f"skip {code}: {str(exc)[:120]}", flush=True)

    payload = {
        "generatedAt": builder.collector.now_iso(),
        "fictional": False,
        "source": "新浪财经真实日 K + qfq 前复权因子",
        "selection": f"从 {len(candidates)} 只具备活跃日线的证券中按成交额与样本完整性筛选，目标 {TARGET} 只",
        "series": series,
    }
    out = ROOT / "seed" / "historical-samples.json"
    out.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"saved {len(series)} series, {out.stat().st_size/1e6:.1f} MB -> {out}")
    print(f"failures={len(failures)}")
    (builder.PROCESSED / "historical-build-failures.json").write_text(
        json.dumps(failures, ensure_ascii=False, indent=2), encoding="utf-8"
    )


if __name__ == "__main__":
    main()
