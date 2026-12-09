// 技术指标：全部基于因果前缀计算，第 60 根起零 null / 零 NaN
import { WARMUP_BARS } from './config.js';

const num = (v) => Number(v);

export function rollingMean(values, window) {
  const out = new Array(values.length).fill(null);
  if (window <= 0) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i];
    if (i >= window) sum -= values[i - window];
    if (i + 1 >= window) out[i] = sum / window;
  }
  return out;
}

export function movingAverages(closes) {
  return {
    ma5: rollingMean(closes, 5),
    ma10: rollingMean(closes, 10),
    ma20: rollingMean(closes, 20),
    ma60: rollingMean(closes, 60),
  };
}

export function bollinger(closes, window = 20, mult = 2) {
  const mid = rollingMean(closes, window);
  const up = new Array(closes.length).fill(null);
  const low = new Array(closes.length).fill(null);
  const bw = new Array(closes.length).fill(null);
  for (let t = 0; t < closes.length; t += 1) {
    if (t + 1 < window) continue;
    let acc = 0;
    for (let j = t + 1 - window; j <= t; j += 1) acc += (closes[j] - mid[t]) ** 2;
    const sigma = Math.sqrt(acc / window);
    up[t] = mid[t] + mult * sigma;
    low[t] = mid[t] - mult * sigma;
    bw[t] = mid[t] ? (up[t] - low[t]) / mid[t] : 0;
  }
  return { mid, up, low, bw };
}

export function atrWilder(bars, period = 14) {
  const n = bars.length;
  const out = new Array(n).fill(null);
  if (!n) return out;
  const tr = new Array(n).fill(0);
  tr[0] = bars[0].h - bars[0].l;
  for (let t = 1; t < n; t += 1) {
    const pc = bars[t - 1].c;
    tr[t] = Math.max(bars[t].h - bars[t].l, Math.abs(bars[t].h - pc), Math.abs(bars[t].l - pc));
  }
  if (n < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += tr[i];
  out[period - 1] = sum / period;
  for (let t = period; t < n; t += 1) out[t] = (out[t - 1] * (period - 1) + tr[t]) / period;
  return out;
}

export function macd(closes, fast = 12, slow = 26, signal = 9) {
  const n = closes.length;
  const dif = new Array(n).fill(0);
  const dea = new Array(n).fill(0);
  const hist = new Array(n).fill(0);
  if (!n) return { dif, dea, hist };
  const aFast = 2 / (fast + 1);
  const aSlow = 2 / (slow + 1);
  const aSig = 2 / (signal + 1);
  let emaFast = closes[0];
  let emaSlow = closes[0];
  let deaPrev = 0;
  for (let t = 0; t < n; t += 1) {
    const c = closes[t];
    emaFast = aFast * c + (1 - aFast) * emaFast;
    emaSlow = aSlow * c + (1 - aSlow) * emaSlow;
    const d = emaFast - emaSlow;
    deaPrev = aSig * d + (1 - aSig) * deaPrev;
    dif[t] = d;
    dea[t] = deaPrev;
    hist[t] = 2 * (d - deaPrev);
  }
  return { dif, dea, hist };
}

function rsiValue(avgUp, avgDn) {
  if (avgUp === 0 && avgDn === 0) return 50;
  if (avgDn === 0) return 100;
  return 100 - 100 / (1 + avgUp / avgDn);
}

export function rsiWilder(closes, period) {
  const n = closes.length;
  const out = new Array(n).fill(null);
  if (n <= period) return out;
  const up = new Array(n).fill(0);
  const dn = new Array(n).fill(0);
  for (let t = 1; t < n; t += 1) {
    const diff = closes[t] - closes[t - 1];
    up[t] = Math.max(diff, 0);
    dn[t] = Math.max(-diff, 0);
  }
  let avgUp = 0;
  let avgDn = 0;
  for (let i = 1; i <= period; i += 1) {
    avgUp += up[i];
    avgDn += dn[i];
  }
  avgUp /= period;
  avgDn /= period;
  out[period] = rsiValue(avgUp, avgDn);
  for (let t = period + 1; t < n; t += 1) {
    avgUp = (avgUp * (period - 1) + up[t]) / period;
    avgDn = (avgDn * (period - 1) + dn[t]) / period;
    out[t] = rsiValue(avgUp, avgDn);
  }
  return out;
}

export function kdj(bars, period = 9) {
  const n = bars.length;
  const kArr = new Array(n).fill(50);
  const dArr = new Array(n).fill(50);
  const jArr = new Array(n).fill(50);
  let kPrev = 50;
  let dPrev = 50;
  for (let t = 0; t < n; t += 1) {
    const lo = Math.max(0, t - period + 1);
    let hi9 = -Infinity;
    let lo9 = Infinity;
    for (let j = lo; j <= t; j += 1) {
      hi9 = Math.max(hi9, bars[j].h);
      lo9 = Math.min(lo9, bars[j].l);
    }
    const rsv = hi9 === lo9 ? 50 : (100 * (bars[t].c - lo9)) / (hi9 - lo9);
    const k = (2 / 3) * kPrev + (1 / 3) * rsv;
    const d = (2 / 3) * dPrev + (1 / 3) * k;
    const j = 3 * k - 2 * d;
    kArr[t] = k;
    dArr[t] = d;
    jArr[t] = j;
    kPrev = k;
    dPrev = d;
  }
  return { k: kArr, d: dArr, j: jArr };
}

// ADX / +DI / -DI：Wilder 平滑。约定：DI 从 period 根起有值，ADX 从 2*period-1 根起有值。
export function adxWilder(bars, period = 14) {
  const n = bars.length;
  const adx = new Array(n).fill(null);
  const plusDI = new Array(n).fill(null);
  const minusDI = new Array(n).fill(null);
  if (n < period * 2) return { adx, plusDI, minusDI };

  const tr = new Array(n).fill(0);
  const plusDm = new Array(n).fill(0);
  const minusDm = new Array(n).fill(0);
  for (let t = 1; t < n; t += 1) {
    const upMove = bars[t].h - bars[t - 1].h;
    const downMove = bars[t - 1].l - bars[t].l;
    plusDm[t] = upMove > downMove && upMove > 0 ? upMove : 0;
    minusDm[t] = downMove > upMove && downMove > 0 ? downMove : 0;
    const prevClose = bars[t - 1].c;
    tr[t] = Math.max(bars[t].h - bars[t].l, Math.abs(bars[t].h - prevClose), Math.abs(bars[t].l - prevClose));
  }

  let trSum = 0;
  let plusSum = 0;
  let minusSum = 0;
  for (let t = 1; t <= period; t += 1) {
    trSum += tr[t];
    plusSum += plusDm[t];
    minusSum += minusDm[t];
  }

  const dx = new Array(n).fill(null);
  const writeDi = (t) => {
    const pdi = trSum > 0 ? (100 * plusSum) / trSum : 0;
    const mdi = trSum > 0 ? (100 * minusSum) / trSum : 0;
    plusDI[t] = pdi;
    minusDI[t] = mdi;
    dx[t] = pdi + mdi > 0 ? (100 * Math.abs(pdi - mdi)) / (pdi + mdi) : 0;
  };

  writeDi(period);
  for (let t = period + 1; t < n; t += 1) {
    trSum = trSum - trSum / period + tr[t];
    plusSum = plusSum - plusSum / period + plusDm[t];
    minusSum = minusSum - minusSum / period + minusDm[t];
    writeDi(t);
  }

  const firstAdxIndex = period * 2 - 1;
  if (n > firstAdxIndex) {
    let sum = 0;
    for (let t = period; t <= firstAdxIndex; t += 1) sum += dx[t];
    adx[firstAdxIndex] = sum / period;
    for (let t = firstAdxIndex + 1; t < n; t += 1) {
      adx[t] = (adx[t - 1] * (period - 1) + dx[t]) / period;
    }
  }
  return { adx, plusDI, minusDI };
}

export function onBalanceVolume(bars) {
  const n = bars.length;
  const out = new Array(n).fill(0);
  for (let t = 1; t < n; t += 1) {
    const volume = Number(bars[t].v) || 0;
    if (bars[t].c > bars[t - 1].c) out[t] = out[t - 1] + volume;
    else if (bars[t].c < bars[t - 1].c) out[t] = out[t - 1] - volume;
    else out[t] = out[t - 1];
  }
  return out;
}

// 周线聚合：每 5 根日 K 合成一根周 K；最后一根允许是不完整的当周。
export function weeklyBars(bars, groupSize = 5) {
  const weeks = [];
  for (let start = 0; start < bars.length; start += groupSize) {
    const end = Math.min(start + groupSize - 1, bars.length - 1);
    const span = bars.slice(start, end + 1);
    let high = -Infinity;
    let low = Infinity;
    let volume = 0;
    for (const bar of span) {
      high = Math.max(high, bar.h);
      low = Math.min(low, bar.l);
      volume += Number(bar.v) || 0;
    }
    weeks.push({
      weekIndex: weeks.length,
      startIndex: start,
      endIndex: end,
      bars: span.length,
      o: span[0].o,
      h: high,
      l: low,
      c: span[span.length - 1].c,
      v: volume,
    });
  }
  return weeks;
}

const avgLast = (values, window) => {
  if (values.length < window) return null;
  let sum = 0;
  for (let i = values.length - window; i < values.length; i += 1) sum += values[i];
  return sum / window;
};

// 以 cursor 为终点（纯因果）的周线读数：周线 MA5 / MA10 与周线趋势。
export function weeklyIndicators(bars, cursor) {
  const end = Math.max(0, Math.min(cursor, bars.length - 1));
  const weeks = weeklyBars(bars.slice(0, end + 1));
  const closes = weeks.map((w) => w.c);
  const ma5 = avgLast(closes, 5);
  const ma10 = avgLast(closes, 10);
  const close = closes.length ? closes[closes.length - 1] : null;
  let trend = 'range';
  if (ma5 !== null && ma10 !== null && close !== null) {
    if (close >= ma5 && ma5 > ma10) trend = 'up';
    else if (close <= ma5 && ma5 < ma10) trend = 'down';
  }
  return {
    weeks: weeks.length,
    close: close === null ? null : Number(close.toFixed(2)),
    ma5: ma5 === null ? null : Number(ma5.toFixed(2)),
    ma10: ma10 === null ? null : Number(ma10.toFixed(2)),
    trend,
    lastWeek: weeks.length ? weeks[weeks.length - 1] : null,
  };
}

// 把周线 MA5 / MA10 对齐回每一根日 K（当周使用截至当日的收盘价）。
function weeklyMaSeries(bars, window) {
  const n = bars.length;
  const out = new Array(n).fill(null);
  const completed = [];
  for (let t = 0; t < n; t += 1) {
    const weekIndex = Math.floor(t / 5);
    while (completed.length < weekIndex) {
      const end = Math.min(completed.length * 5 + 4, n - 1);
      completed.push(bars[end].c);
    }
    const series = completed.concat([bars[t].c]);
    const value = avgLast(series, window);
    out[t] = value === null ? null : value;
  }
  return out;
}

export function computeIndicators(bars) {
  const closes = bars.map((b) => num(b.c));
  const volumes = bars.map((b) => num(b.v));
  const ma = movingAverages(closes);
  const boll = bollinger(closes);
  const macdValues = macd(closes);
  const kdjValues = kdj(bars);
  const adxValues = adxWilder(bars, 14);
  return {
    ma5: ma.ma5,
    ma10: ma.ma10,
    ma20: ma.ma20,
    ma60: ma.ma60,
    bollMid: boll.mid,
    bollUp: boll.up,
    bollLow: boll.low,
    bollBw: boll.bw,
    atr14: atrWilder(bars, 14),
    volMa5: rollingMean(volumes, 5),
    volMa10: rollingMean(volumes, 10),
    macdDif: macdValues.dif,
    macdDea: macdValues.dea,
    macdHist: macdValues.hist,
    rsi6: rsiWilder(closes, 6),
    rsi12: rsiWilder(closes, 12),
    rsi24: rsiWilder(closes, 24),
    kdjK: kdjValues.k,
    kdjD: kdjValues.d,
    kdjJ: kdjValues.j,
    adx14: adxValues.adx,
    plusDI14: adxValues.plusDI,
    minusDI14: adxValues.minusDI,
    obv: onBalanceVolume(bars),
    weeklyMa5: weeklyMaSeries(bars, 5),
    weeklyMa10: weeklyMaSeries(bars, 10),
  };
}

const finiteOrNull = (v) => (v === null || v === undefined ? null : Number.isFinite(Number(v)) ? Number(v) : null);

export function sliceIndicators(indicators, start, end) {
  const out = {};
  for (const [key, values] of Object.entries(indicators)) {
    out[key] = values.slice(start, end + 1).map(finiteOrNull);
  }
  return out;
}

function clusterLevels(points, tol) {
  const items = [...points].sort((a, b) => a.price - b.price);
  const clusters = [];
  for (const point of items) {
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(point.price - last.price) <= tol) {
      const n = last.touches;
      last.price = (last.price * n + point.price) / (n + 1);
      last.touches = n + 1;
      last.lastIndex = Math.max(last.lastIndex, point.index);
      last.kinds.add(point.kind);
    } else {
      clusters.push({ price: point.price, touches: 1, lastIndex: point.index, kinds: new Set([point.kind]) });
    }
  }
  return clusters;
}

export function supportResistance(bars, cursor, atrValue) {
  if (cursor <= 0 || cursor >= bars.length) return { supports: [], resistances: [] };
  let atr = Number(atrValue);
  if (!Number.isFinite(atr) || atr <= 0) atr = Math.max(bars[cursor].c * 0.015, 0.05);
  const tol = 0.75 * atr;
  const start = Math.max(0, cursor - 79);
  const closeNow = bars[cursor].c;
  const points = [];
  for (let p = Math.max(start, 3); p <= cursor - 3; p += 1) {
    let isHigh = true;
    let isLow = true;
    for (let j = p - 3; j <= p + 3; j += 1) {
      if (j === p) continue;
      if (bars[j].h >= bars[p].h) isHigh = false;
      if (bars[j].l <= bars[p].l) isLow = false;
    }
    if (isHigh) points.push({ price: bars[p].h, index: p, kind: 'high' });
    if (isLow) points.push({ price: bars[p].l, index: p, kind: 'low' });
  }
  const recentLo = Math.max(start, cursor - 39);
  let maxH = -Infinity;
  let minL = Infinity;
  let maxI = recentLo;
  let minI = recentLo;
  for (let i = recentLo; i <= cursor; i += 1) {
    if (bars[i].h > maxH) { maxH = bars[i].h; maxI = i; }
    if (bars[i].l < minL) { minL = bars[i].l; minI = i; }
  }
  points.push({ price: maxH, index: maxI, kind: 'high' });
  points.push({ price: minL, index: minI, kind: 'low' });

  const clusters = clusterLevels(points, tol);
  let above = clusters.filter((c) => c.price > closeNow * 1.001).sort((a, b) => a.price - b.price);
  let below = clusters.filter((c) => c.price < closeNow * 0.999).sort((a, b) => b.price - a.price);
  let resistances = above.slice(0, 2);
  let supports = below.slice(0, 2);
  while (resistances.length + supports.length > 3) {
    const farR = resistances[resistances.length - 1];
    const farS = supports[supports.length - 1];
    if (!farR) supports.pop();
    else if (!farS) resistances.pop();
    else if (farR.price - closeNow >= closeNow - farS.price) resistances.pop();
    else supports.pop();
  }
  const toDto = (cluster, side) => {
    let label = '高低点密集区';
    if (cluster.kinds.size === 1 && cluster.kinds.has('high')) label = '前高';
    else if (cluster.kinds.size === 1 && cluster.kinds.has('low')) label = '前低';
    return {
      price: Number(cluster.price.toFixed(2)),
      side,
      label,
      touches: cluster.touches,
      age: cursor - cluster.lastIndex,
    };
  };
  return {
    supports: supports.map((c) => toDto(c, 'support')),
    resistances: resistances.map((c) => toDto(c, 'resistance')),
  };
}

export function volumeRatio(bars, indicators, index, usePrev = true) {
  const ref = usePrev && index > 0 ? index - 1 : index;
  const ma5 = indicators.volMa5[ref];
  if (!ma5) return 1;
  return bars[index].v / ma5;
}

export function assertIndicatorsFinite(indicators, from = WARMUP_BARS) {
  for (const [key, values] of Object.entries(indicators)) {
    for (let i = from; i < values.length; i += 1) {
      if (values[i] === null || !Number.isFinite(values[i])) {
        throw new Error(`指标 ${key} 在索引 ${i} 不是有限值`);
      }
    }
  }
}
