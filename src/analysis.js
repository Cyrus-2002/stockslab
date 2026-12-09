// 纯因果技术研判 DTO：只描述 cursor 及之前已经发生的状态、证据与失效条件。
// 不预测涨跌，不给出买卖建议。
import { supportResistance, volumeRatio, weeklyIndicators } from './indicators.js';

const DISCLAIMER = '仅为历史状态描述，不构成预测或建议';

const num = (v) => (v === null || v === undefined ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const round = (v, digits = 2) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(Number(v).toFixed(digits)));

function percentileRank(values, value) {
  if (!Number.isFinite(value)) return null;
  const finite = values.filter((v) => Number.isFinite(v));
  if (!finite.length) return null;
  const below = finite.filter((v) => v <= value).length;
  return below / finite.length;
}

function maAlignment(ma5, ma20, ma60, close) {
  if (!Number.isFinite(ma5) || !Number.isFinite(ma20) || !Number.isFinite(ma60)) return 'mixed';
  if (ma5 > ma20 && ma20 > ma60 && close >= ma20) return 'bull';
  if (ma5 < ma20 && ma20 < ma60 && close <= ma20) return 'bear';
  return 'mixed';
}

function trendFromAlignment(alignment) {
  if (alignment === 'bull') return { code: 'up', label: '多头' };
  if (alignment === 'bear') return { code: 'down', label: '空头' };
  return { code: 'range', label: '震荡' };
}

function adxView(value, plusDI, minusDI) {
  if (!Number.isFinite(value)) {
    return { value: null, plusDI: null, minusDI: null, strength: 'unknown', strengthLabel: '趋势强度未知' };
  }
  let strength = 'weak';
  let strengthLabel = '趋势偏弱';
  if (value >= 25) {
    strength = 'trending';
    strengthLabel = '趋势增强';
  } else if (value >= 20) {
    strength = 'developing';
    strengthLabel = '趋势初成';
  }
  return {
    value: round(value, 1),
    plusDI: round(plusDI, 1),
    minusDI: round(minusDI, 1),
    strength,
    strengthLabel,
  };
}

function macdView(indicators, cursor) {
  const dif = num(indicators.macdDif[cursor]);
  const dea = num(indicators.macdDea[cursor]);
  const hist = num(indicators.macdHist[cursor]);
  const prevDif = cursor > 0 ? num(indicators.macdDif[cursor - 1]) : null;
  const prevDea = cursor > 0 ? num(indicators.macdDea[cursor - 1]) : null;
  let cross = 'none';
  if (dif !== null && dea !== null && prevDif !== null && prevDea !== null) {
    const now = dif - dea;
    const prev = prevDif - prevDea;
    if (now > 0 && prev <= 0) cross = 'golden_cross';
    else if (now < 0 && prev >= 0) cross = 'death_cross';
  }
  const zone = dif !== null && dif >= 0 ? 'above_zero' : 'below_zero';
  const crossLabel = cross === 'golden_cross' ? '金叉' : cross === 'death_cross' ? '死叉' : null;
  const zoneLabel = zone === 'above_zero' ? '零轴上方' : '零轴下方';
  const state = cross !== 'none' ? cross : zone;
  const stateLabel = crossLabel ? `${crossLabel}（${zoneLabel}）` : zoneLabel;
  return {
    dif: round(dif, 3),
    dea: round(dea, 3),
    hist: round(hist, 3),
    cross,
    crossLabel,
    zone,
    zoneLabel,
    state,
    stateLabel,
  };
}

function rsiView(indicators, cursor) {
  const rsi6 = num(indicators.rsi6[cursor]);
  const rsi12 = num(indicators.rsi12[cursor]);
  let label = '中性';
  if (rsi6 !== null && rsi6 >= 70) label = '超买区';
  else if (rsi6 !== null && rsi6 <= 30) label = '超卖区';
  else if (rsi6 !== null && rsi6 >= 55) label = '偏强';
  else if (rsi6 !== null && rsi6 <= 45) label = '偏弱';
  return { rsi6: round(rsi6, 1), rsi12: round(rsi12, 1), label };
}

function kdjView(indicators, cursor) {
  const k = num(indicators.kdjK[cursor]);
  const d = num(indicators.kdjD[cursor]);
  const j = num(indicators.kdjJ[cursor]);
  let state = 'neutral';
  let stateLabel = '中性';
  if ((k !== null && k >= 80) || (j !== null && j >= 100)) {
    state = 'overbought';
    stateLabel = '高位钝化';
  } else if ((k !== null && k <= 20) || (j !== null && j <= 0)) {
    state = 'oversold';
    stateLabel = '低位钝化';
  }
  return { k: round(k, 1), d: round(d, 1), j: round(j, 1), state, stateLabel };
}

function volatilityView(bars, indicators, cursor) {
  const atr = num(indicators.atr14[cursor]);
  const close = bars[cursor].c;
  const atrPct = atr !== null && close > 0 ? (atr / close) * 100 : null;
  const atrWindow = [];
  for (let i = Math.max(0, cursor - 19); i <= cursor; i += 1) {
    const value = num(indicators.atr14[i]);
    if (value !== null && bars[i].c > 0) atrWindow.push((value / bars[i].c) * 100);
  }
  const atrPercentile = percentileRank(atrWindow, atrPct);
  const bw = num(indicators.bollBw[cursor]);
  const bwWindow = [];
  for (let i = Math.max(0, cursor - 19); i <= cursor; i += 1) {
    const value = num(indicators.bollBw[i]);
    if (value !== null) bwWindow.push(value * 100);
  }
  const bwValue = bw === null ? null : bw * 100;
  const bollBwPercentile = percentileRank(bwWindow, bwValue);
  let label = '常态';
  if (atrPercentile !== null && atrPercentile >= 0.75) label = '高波动';
  else if (atrPercentile !== null && atrPercentile <= 0.25) label = '低波动';
  return {
    atrPct: round(atrPct, 2),
    atrPercentile20: atrPercentile === null ? null : round(atrPercentile, 2),
    bollBwPct: round(bwValue, 2),
    bollBwPercentile20: bollBwPercentile === null ? null : round(bollBwPercentile, 2),
    label,
  };
}

function volumeView(bars, indicators, cursor) {
  const ratio = volumeRatio(bars, indicators, cursor);
  let obvSlope = null;
  let obvChange = null;
  if (cursor >= 20) {
    const now = num(indicators.obv[cursor]);
    const past = num(indicators.obv[cursor - 20]);
    if (now !== null && past !== null) {
      obvChange = now - past;
      let total = 0;
      for (let i = cursor - 19; i <= cursor; i += 1) total += Math.abs(Number(bars[i].v) || 0);
      obvSlope = total > 0 ? obvChange / total : 0;
    }
  }
  let trend = 'flat';
  let label = '资金平衡';
  if (obvSlope !== null && obvSlope > 0.05) {
    trend = 'accumulation';
    label = '资金流入';
  } else if (obvSlope !== null && obvSlope < -0.05) {
    trend = 'distribution';
    label = '资金流出';
  }
  return {
    ratio: round(ratio, 2),
    obvChange20: round(obvChange, 0),
    obvSlope20: round(obvSlope, 3),
    trend,
    label,
  };
}

function relativeStrengthView(bars, factors, cursor) {
  if (!factors || !Array.isArray(factors.marketRet) || cursor < 20) return null;
  const stock = bars[cursor].c / bars[cursor - 20].c - 1;
  let marketLog = 0;
  let sectorLog = 0;
  for (let i = cursor - 19; i <= cursor; i += 1) {
    marketLog += factors.marketRet[i] || 0;
    sectorLog += factors.sectorRet[i] || 0;
  }
  const market = Math.exp(marketLog) - 1;
  const sector = Math.exp(sectorLog) - 1;
  const vsMarket = stock - market;
  const vsSector = stock - sector;
  let label = '与市场同步';
  if (vsMarket >= 0.03 && vsSector >= 0.03) label = '强于大盘与板块';
  else if (vsMarket <= -0.03 && vsSector <= -0.03) label = '弱于大盘与板块';
  else if (vsMarket >= 0.03) label = '强于大盘';
  else if (vsMarket <= -0.03) label = '弱于大盘';
  return {
    window: 20,
    stockPct: round(stock * 100, 2),
    marketPct: round(market * 100, 2),
    sectorPct: round(sector * 100, 2),
    vsMarketPct: round(vsMarket * 100, 2),
    vsSectorPct: round(vsSector * 100, 2),
    label,
  };
}

function detectPattern(bars, cursor) {
  const bar = bars[cursor];
  const o = Number(bar.o);
  const c = Number(bar.c);
  const h = Number(bar.h);
  const l = Number(bar.l);
  const body = Math.abs(c - o);
  const range = h - l;
  const upper = h - Math.max(o, c);
  const lower = Math.min(o, c) - l;
  const pattern = (code, label, evidence) => ({ code, label, evidence });
  if (!(range > 0)) return pattern('normal', '普通', '当日无有效振幅。');

  const prev = cursor > 0 ? bars[cursor - 1] : null;
  if (prev) {
    const po = Number(prev.o);
    const pc = Number(prev.c);
    if (c > o && pc < po && c >= po && o <= pc) {
      return pattern('bullish_engulfing', '阳包阴', '当日阳线实体完全包住前一根阴线实体。');
    }
    if (c < o && pc > po && c <= po && o >= pc) {
      return pattern('bearish_engulfing', '阴包阳', '当日阴线实体完全包住前一根阳线实体。');
    }
  }
  if (body <= range * 0.1) {
    return pattern('doji', '十字星', `实体仅占振幅 ${(body / range * 100).toFixed(0)}%，多空接近均衡。`);
  }
  if (lower >= 2 * body && upper <= 0.5 * body) {
    return pattern('hammer', '锤子线', `下影线约为实体的 ${(lower / Math.max(body, 1e-6)).toFixed(1)} 倍，下方承接明显。`);
  }
  if (upper >= 2 * body && lower <= 0.5 * body) {
    return pattern('shooting_star', '射击之星', `上影线约为实体的 ${(upper / Math.max(body, 1e-6)).toFixed(1)} 倍，上方抛压明显。`);
  }
  return pattern('normal', '普通', '当日 K 线未出现典型单根或双根形态。');
}

function levelsView(bars, indicators, cursor) {
  const sr = supportResistance(bars, cursor, indicators.atr14[cursor]);
  const close = bars[cursor].c;
  const support = sr.supports[0] || null;
  const resistance = sr.resistances[0] || null;
  return {
    support,
    resistance,
    supportDistancePct: support === null ? null : round(((close - support.price) / close) * 100, 2),
    resistanceDistancePct: resistance === null ? null : round(((resistance.price - close) / close) * 100, 2),
  };
}

export function buildAnalysis({ bars, indicators, cursor, factors = null, fundamentals = null }) {
  const idx = Math.max(0, Math.min(Number(cursor), bars.length - 1));
  const bar = bars[idx];
  const close = Number(bar.c);
  const ma5 = num(indicators.ma5[idx]);
  const ma20 = num(indicators.ma20[idx]);
  const ma60 = num(indicators.ma60[idx]);
  const alignment = maAlignment(ma5, ma20, ma60, close);
  const daily = trendFromAlignment(alignment);

  const weekly = weeklyIndicators(bars, idx);
  const weeklyTrend = weekly.trend === 'up'
    ? { code: 'up', label: '多头' }
    : weekly.trend === 'down'
      ? { code: 'down', label: '空头' }
      : { code: 'range', label: '震荡' };

  const adx = adxView(num(indicators.adx14[idx]), num(indicators.plusDI14[idx]), num(indicators.minusDI14[idx]));
  const macd = macdView(indicators, idx);
  const rsi = rsiView(indicators, idx);
  const kdj = kdjView(indicators, idx);
  const volatility = volatilityView(bars, indicators, idx);
  const volume = volumeView(bars, indicators, idx);
  const relativeStrength = relativeStrengthView(bars, factors, idx);
  const pattern = detectPattern(bars, idx);
  const levels = levelsView(bars, indicators, idx);

  const alignmentLabel = alignment === 'bull' ? '多头排列' : alignment === 'bear' ? '空头排列' : '均线缠绕';
  const evidence = [];
  if (ma5 !== null && ma20 !== null && ma60 !== null) {
    evidence.push(
      `日线 MA5/MA20/MA60 为 ${ma5.toFixed(2)}/${ma20.toFixed(2)}/${ma60.toFixed(2)}，${alignmentLabel}，收盘${close >= ma20 ? '站上' : '位于'} MA20 ${close >= ma20 ? '上方' : '下方'}。`
    );
  }
  if (adx.value !== null) {
    evidence.push(`ADX ${adx.value}（${adx.strengthLabel}），+DI ${adx.plusDI} / -DI ${adx.minusDI}。`);
  }
  if (weekly.ma5 !== null && weekly.ma10 !== null) {
    evidence.push(`周线 MA5/MA10 为 ${weekly.ma5}/${weekly.ma10}，周线趋势${weeklyTrend.label}。`);
  }
  evidence.push(`MACD ${macd.stateLabel}，RSI6 ${rsi.rsi6 === null ? '—' : rsi.rsi6}（${rsi.label}），KDJ ${kdj.stateLabel}。`);
  if (volume.ratio !== null) {
    evidence.push(`量比 ${volume.ratio}，OBV 20 日${volume.label}；最近一根为${pattern.label}。`);
  }
  if (relativeStrength) {
    evidence.push(`近 20 日相对大盘 ${relativeStrength.vsMarketPct >= 0 ? '+' : ''}${relativeStrength.vsMarketPct}%，相对板块 ${relativeStrength.vsSectorPct >= 0 ? '+' : ''}${relativeStrength.vsSectorPct}%。`);
  }
  while (evidence.length < 3) {
    evidence.push(`收盘价 ${close.toFixed(2)}，处于最近 60 根日线的已实现区间内。`);
  }

  return {
    asOf: { barIndex: idx, date: bar.d },
    trend: {
      daily: {
        code: daily.code,
        label: daily.label,
        alignment,
        alignmentLabel,
        ma5: round(ma5, 2),
        ma20: round(ma20, 2),
        ma60: round(ma60, 2),
        closeAboveMa20: ma20 === null ? null : close >= ma20,
      },
      weekly: {
        code: weeklyTrend.code,
        label: weeklyTrend.label,
        ma5: weekly.ma5,
        ma10: weekly.ma10,
        weeks: weekly.weeks,
        close: weekly.close,
      },
      adx,
      summary: `日线${daily.label}，周线${weeklyTrend.label}，${alignmentLabel}。`,
    },
    momentum: { macd, rsi, kdj },
    volatility,
    volume,
    relativeStrength,
    pattern,
    levels,
    evidence: evidence.slice(0, 5),
    fundamentals: fundamentals
      ? { available: true, trendCode: fundamentals.trendCode, trendLabel: fundamentals.trendLabel, disclosure: fundamentals.disclosure }
      : { available: false, trendCode: null, trendLabel: null, disclosure: null },
    disclaimer: DISCLAIMER,
  };
}

export { DISCLAIMER as ANALYSIS_DISCLAIMER };
