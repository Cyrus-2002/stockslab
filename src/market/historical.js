// 引擎 B：真实历史行情匿名盲测回放适配器
import { FIRST_NODE_INDEX, PRICE_MAX, PRICE_MIN, VISIBLE_MAX, VISIBLE_MIN, WARMUP_BARS } from '../config.js';
import { enforceLimits } from './generator.js';
import { volumeRatio } from '../indicators.js';

export const MIN_SERIES_BARS = WARMUP_BARS + VISIBLE_MIN; // 216

export function pickWindow(bars, rng) {
  const total = bars.length;
  if (total < MIN_SERIES_BARS) throw new Error(`历史序列长度不足：需要至少 ${MIN_SERIES_BARS} 根，实际 ${total} 根`);
  const maxLen = Math.min(total, WARMUP_BARS + VISIBLE_MAX);
  const length = rng.int(MIN_SERIES_BARS, maxLen);
  const start = rng.int(0, total - length);
  return [bars.slice(start, start + length), start];
}

export function anonymize(bars, rng, meta) {
  const [window, offset] = pickWindow(bars, rng);
  const nodeClose = Number(window[FIRST_NODE_INDEX].c);
  let scale = 1;
  if (nodeClose < PRICE_MIN) scale = (PRICE_MIN * 1.05) / Math.max(nodeClose, 0.01);
  else if (nodeClose > PRICE_MAX) scale = (PRICE_MAX * 0.95) / nodeClose;
  let minLow = Infinity;
  for (let i = WARMUP_BARS; i < window.length; i += 1) minLow = Math.min(minLow, Number(window[i].l));
  if (minLow * scale < 2) scale = 2 / Math.max(minLow, 0.01);

  const out = window.map((bar, i) => ({
    i,
    d: i >= WARMUP_BARS ? `D${String(i - WARMUP_BARS + 1).padStart(2, '0')}` : `W${String(i + 1).padStart(2, '0')}`,
    o: Number((Number(bar.o) * scale).toFixed(2)),
    h: Number((Number(bar.h) * scale).toFixed(2)),
    l: Number((Number(bar.l) * scale).toFixed(2)),
    c: Number((Number(bar.c) * scale).toFixed(2)),
    v: Math.max(1, Math.round(Number(bar.v) || 0)),
  }));
  const normalized = enforceLimits(out);

  const code = rng.int(1, 99);
  const letter = String.fromCharCode(65 + (code % 26));
  const alias = `匿名标的 #${letter}${String(code).padStart(2, '0')}`;
  const dates = window.map((b) => String(b.d || ''));
  const years = [...new Set(dates.map((d) => d.slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))].sort();
  const reveal = {
    kind: 'historical',
    symbol: meta.symbol || '',
    name: meta.name || '',
    market: meta.market || '',
    dateRange: dates.length ? `${dates[0]} ~ ${dates[dates.length - 1]}` : '',
    yearRange: years.length ? (years.length === 1 ? years[0] : `${years[0]}~${years[years.length - 1]}`) : '',
    note: meta.note || '价格已按等比归一化缩放，收益率与原始序列一致。',
    scale: Number(scale.toFixed(6)),
  };
  return { bars: normalized, alias, reveal, offset, scale };
}

export function autoStages(bars, indicators, window = 24) {
  const stages = [];
  const last = bars.length - 1;
  let idx = WARMUP_BARS;
  while (idx <= last) {
    let end = Math.min(idx + window - 1, last);
    if (last - end < 8) end = last;
    const segRet = bars[end].c / bars[idx].c - 1;
    const bwVals = indicators.bollBw.slice(idx, end + 1).filter((v) => v !== null);
    const bwMin = bwVals.length ? Math.min(...bwVals) : null;
    const vrVals = [];
    for (let i = idx; i <= end; i += 1) vrVals.push(volumeRatio(bars, indicators, i));
    const vrMax = vrVals.length ? Math.max(...vrVals) : 1;
    let label;
    let theory;
    if (segRet >= 0.04) {
      label = '上行段';
      theory = 'ma_trend';
    } else if (segRet <= -0.04) {
      label = '下行段';
      theory = 'ma_trend';
    } else {
      label = '震荡段';
      theory = bwMin !== null && bwMin < 0.1 ? 'boll_squeeze' : 'volume_price';
    }
    let hiI = idx;
    let loI = idx;
    for (let i = idx; i <= end; i += 1) {
      if (bars[i].h > bars[hiI].h) hiI = i;
      if (bars[i].l < bars[loI].l) loI = i;
    }
    let anchor;
    if (Math.abs(segRet) < 0.04) anchor = `区间高低点 ¥${bars[hiI].h.toFixed(2)} / ¥${bars[loI].l.toFixed(2)}`;
    else if (segRet > 0) anchor = `阶段高点 ¥${bars[hiI].h.toFixed(2)}`;
    else anchor = `阶段低点 ¥${bars[loI].l.toFixed(2)}`;
    stages.push({
      stageId: `hist_${idx}`,
      label: `${label}（${(segRet * 100).toFixed(1)}%）`,
      theoryId: theory,
      anchorLabel: anchor,
      from: idx,
      to: end,
      bars: end - idx + 1,
      targetReturn: Number(segRet.toFixed(4)),
      pathShape: 'auto',
      hidden: false,
      maxVolumeRatio: Number(vrMax.toFixed(2)),
    });
    idx = end + 1;
  }
  return stages;
}

function divergence(bars, indicators, cursor) {
  if (cursor < 25) return null;
  const close = bars[cursor].c;
  const difNow = indicators.macdDif[cursor];
  let peakI = cursor - 20;
  let troughI = cursor - 20;
  for (let i = cursor - 20; i <= cursor - 4; i += 1) {
    if (bars[i].c > bars[peakI].c) peakI = i;
    if (bars[i].c < bars[troughI].c) troughI = i;
  }
  if (close > bars[peakI].c && difNow < indicators.macdDif[peakI]) {
    return { theoryId: 'bear_divergence', label: '顶背离' };
  }
  if (close < bars[troughI].c && difNow > indicators.macdDif[troughI]) {
    return { theoryId: 'bull_divergence', label: '底背离' };
  }
  return null;
}

export function autoAnchors(bars, indicators, limit = 8) {
  const found = [];
  const start = WARMUP_BARS;
  const last = bars.length - 1;
  for (let i = start; i <= last; i += 1) {
    const close = bars[i].c;
    const { o, h, l } = bars[i];
    const body = Math.abs(close - o);
    const vr = volumeRatio(bars, indicators, i);
    const ma20 = indicators.ma20[i];
    const bw = indicators.bollBw[i];
    let item = null;
    const div = divergence(bars, indicators, i);
    if (div) item = div;
    else if (i >= 20 && close > Math.max(...bars.slice(i - 19, i).map((b) => b.h)) && vr >= 1.8) {
      item = { theoryId: 'box_breakout', label: `放量突破（量比 ${vr.toFixed(1)}）` };
    } else if (Math.min(o, close) - l >= 2 * Math.max(body, 0.01) && vr >= 2.3) {
      item = { theoryId: 'panic_hammer', label: `巨量金针（量比 ${vr.toFixed(1)}）` };
    } else if (ma20 && Math.abs(close - ma20) / ma20 < 0.012 && vr <= 0.7) {
      item = { theoryId: 'ma_pullback', label: `缩量回踩20日线（量比 ${vr.toFixed(1)}）` };
    } else if (bw !== null) {
      const window = indicators.bollBw.slice(Math.max(0, i - 19), i + 1).filter((v) => v !== null);
      if (window.length && bw <= Math.min(...window) + 1e-9 && bw < 0.1) {
        item = { theoryId: 'boll_squeeze', label: `布林收口（带宽 ${(bw * 100).toFixed(1)}%）` };
      }
    }
    if (item) found.push({ barIndex: i, theoryId: item.theoryId, label: item.label, stageLabel: '自动识别' });
  }
  const deduped = [];
  for (const item of found) {
    const prev = deduped[deduped.length - 1];
    if (prev && item.barIndex - prev.barIndex < 8 && prev.theoryId === item.theoryId) continue;
    deduped.push(item);
  }
  if (deduped.length > limit) {
    const step = Math.max(1, Math.floor(deduped.length / limit));
    return deduped.filter((_, i) => i % step === 0).slice(0, limit);
  }
  return deduped;
}

export function seriesSummary(bars) {
  if (!bars.length) return { bars: 0 };
  const closes = bars.map((b) => b.c);
  const rets = [];
  for (let i = 1; i < closes.length; i += 1) rets.push(Math.log(closes[i] / closes[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / (rets.length || 1);
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length || 1);
  return {
    bars: bars.length,
    start: String(bars[0].d || ''),
    end: String(bars[bars.length - 1].d || ''),
    totalReturnPct: Number(((closes[closes.length - 1] / closes[0] - 1) * 100).toFixed(2)),
    dailyVolPct: Number((Math.sqrt(variance) * 100).toFixed(2)),
  };
}
