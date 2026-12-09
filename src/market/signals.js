// 盘中通俗技术提示条：客观状态描述，非预测
import { volumeRatio } from '../indicators.js';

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
    return { text: '价格创近20日新高但 MACD 未同步 · 顶背离迹象', theoryId: 'bear_divergence', level: 'bear', weight: 9 };
  }
  if (close < bars[troughI].c && difNow > indicators.macdDif[troughI]) {
    return { text: '价格创近20日新低但 MACD 抬升 · 底背离迹象', theoryId: 'bull_divergence', level: 'bull', weight: 9 };
  }
  return null;
}

export function liveSignals(bars, indicators, cursor, sr) {
  const cands = [];
  const bar = bars[cursor];
  const close = bar.c;
  const { o, h, l } = bar;
  const body = Math.abs(close - o);
  const vr = volumeRatio(bars, indicators, cursor);
  const ma5 = indicators.ma5[cursor];
  const ma20 = indicators.ma20[cursor];
  const ma60 = indicators.ma60[cursor];
  const dif = indicators.macdDif[cursor];
  const dea = indicators.macdDea[cursor];
  const rsi6 = indicators.rsi6[cursor];
  const bw = indicators.bollBw[cursor];

  const div = divergence(bars, indicators, cursor);
  if (div) cands.push(div);

  const lower = Math.min(o, close) - l;
  if (lower >= 2 * Math.max(body, 0.01) && vr >= 2.3) {
    cands.push({ text: `巨量长下影 · 恐慌释放（量比 ${vr.toFixed(1)}）`, theoryId: 'panic_hammer', level: 'bull', weight: 8 });
  }

  for (const level of sr.supports || []) {
    if (Math.abs(close - level.price) / close < 0.008) {
      cands.push({ text: `贴近支撑 ¥${level.price.toFixed(2)}（${level.label}）`, theoryId: 'box_breakout', level: 'bull', weight: 7.5 });
      break;
    }
  }
  for (const level of sr.resistances || []) {
    const dist = (level.price - close) / close;
    if (dist >= -0.003 && dist < 0.008) {
      if (vr >= 1.8) {
        cands.push({ text: `放量站上阻力 ¥${level.price.toFixed(2)} · 真假待回踩确认`, theoryId: 'box_breakout', level: 'bull', weight: 7.8 });
      } else {
        cands.push({ text: `逼近阻力 ¥${level.price.toFixed(2)}（${level.label}）`, theoryId: 'box_breakout', level: 'bear', weight: 7.2 });
      }
      break;
    }
  }

  if (cursor >= 20) {
    let priorHigh = -Infinity;
    for (let i = cursor - 19; i < cursor; i += 1) priorHigh = Math.max(priorHigh, bars[i].h);
    if (close > priorHigh && vr >= 1.8) {
      cands.push({ text: `放量突破近20日高点 · 待回踩确认（量比 ${vr.toFixed(1)}）`, theoryId: 'box_breakout', level: 'bull', weight: 7 });
    }
  }

  if (ma20 && ma60) {
    const near = Math.abs(close - ma20) / ma20;
    if (near < 0.015 && vr <= 0.8) {
      if (close >= ma60) {
        cands.push({ text: `缩量回踩20日线 · 抛压轻（量比 ${vr.toFixed(1)}）`, theoryId: 'ma_pullback', level: 'bull', weight: 7 });
      } else {
        cands.push({ text: `缩量靠近20日线 · 趋势待确认（量比 ${vr.toFixed(1)}）`, theoryId: 'ma_pullback', level: 'neutral', weight: 6 });
      }
    }
  }

  if (bw !== null) {
    const window = indicators.bollBw.slice(Math.max(0, cursor - 19), cursor + 1).filter((v) => v !== null);
    if (window.length && bw <= Math.min(...window) + 1e-9 && bw < 0.12) {
      cands.push({ text: `布林带宽收口 · 变盘临近（带宽 ${(bw * 100).toFixed(1)}%）`, theoryId: 'boll_squeeze', level: 'neutral', weight: 6.5 });
    }
  }

  if (ma5 && ma20 && ma60) {
    if (ma5 > ma20 && ma20 > ma60 && close > ma20) {
      cands.push({ text: '均线多头排列 · 趋势偏强', theoryId: 'ma_trend', level: 'bull', weight: 5.5 });
    } else if (ma5 < ma20 && ma20 < ma60 && close < ma20) {
      cands.push({ text: '均线空头排列 · 趋势偏弱', theoryId: 'ma_trend', level: 'bear', weight: 5.5 });
    } else {
      cands.push({ text: '均线缠绕 · 方向不明', theoryId: 'ma_trend', level: 'neutral', weight: 4 });
    }
  }

  if (vr >= 1.8) {
    cands.push({ text: `放量 · 多空分歧加大（量比 ${vr.toFixed(1)}）`, theoryId: 'volume_price', level: 'neutral', weight: 5 });
  } else if (vr <= 0.55) {
    cands.push({ text: `地量 · 观望情绪浓（量比 ${vr.toFixed(1)}）`, theoryId: 'volume_price', level: 'neutral', weight: 5 });
  }

  if (cursor > 0) {
    const pDif = indicators.macdDif[cursor - 1];
    const pDea = indicators.macdDea[cursor - 1];
    if (dif - dea > 0 && pDif - pDea <= 0) {
      cands.push({ text: 'MACD 金叉 · 动能转强', theoryId: 'ma_trend', level: 'bull', weight: 5.2 });
    } else if (dif - dea < 0 && pDif - pDea >= 0) {
      cands.push({ text: 'MACD 死叉 · 动能转弱', theoryId: 'ma_trend', level: 'bear', weight: 5.2 });
    }
  }

  if (rsi6 !== null) {
    if (rsi6 <= 30) {
      cands.push({ text: `RSI ${rsi6.toFixed(0)}（超卖区）`, theoryId: 'bull_divergence', level: 'bull', weight: 4.6 });
    } else if (rsi6 >= 70) {
      cands.push({ text: `RSI ${rsi6.toFixed(0)}（超买区）`, theoryId: 'bear_divergence', level: 'bear', weight: 4.6 });
    } else {
      const state = rsi6 >= 55 ? '偏强' : rsi6 <= 45 ? '偏弱' : '中性';
      cands.push({ text: `RSI ${rsi6.toFixed(0)}（${state}）`, theoryId: 'volume_price', level: 'neutral', weight: 3.2 });
    }
  }

  cands.sort((a, b) => b.weight - a.weight);
  const picked = [];
  const seen = new Set();
  for (const item of cands) {
    if (seen.has(item.theoryId) && picked.length < 2) continue;
    picked.push({ text: item.text, theoryId: item.theoryId, level: item.level });
    seen.add(item.theoryId);
    if (picked.length === 2) break;
  }
  if (picked.length < 2) {
    for (const item of cands) {
      if (picked.length === 2) break;
      if (picked.every((p) => p.text !== item.text)) {
        picked.push({ text: item.text, theoryId: item.theoryId, level: item.level });
      }
    }
  }
  return picked;
}
