// 市场环境层：把「外部环境是因」落成可读数、可归因、可复盘的数据
import { clamp } from '../rng.js';
import { volumeRatio } from '../indicators.js';

function factorStrength(returns, cursor, window = 20) {
  const lo = Math.max(1, cursor - window + 1);
  let sum = 0;
  for (let i = lo; i <= cursor; i += 1) sum += returns[i] || 0;
  const change = Math.exp(sum) - 1;
  const strength = clamp(change / 0.06, -1, 1);
  let trend = 'flat';
  let label = '震荡';
  if (change > 0.02) {
    trend = 'up';
    label = '偏强';
  } else if (change < -0.02) {
    trend = 'down';
    label = '偏弱';
  }
  return { available: true, trend, label, change20: Number((change * 100).toFixed(2)), strength: Number(strength.toFixed(3)) };
}

function unavailable(note) {
  return { available: false, trend: null, label: '不可用', change20: null, strength: 0, note };
}

function realizedVol(bars, cursor, window = 20) {
  const closes = bars.map((b) => b.c);
  if (cursor < 2) return [0, 0.5];
  const rets = [];
  for (let t = 1; t <= cursor; t += 1) rets.push(Math.log(closes[t] / closes[t - 1]));
  if (rets.length < window) {
    const mean = rets.reduce((a, b) => a + b, 0) / (rets.length || 1);
    const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length || 1);
    return [Math.sqrt(variance), 0.5];
  }
  const std = (arr) => {
    const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
    return Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / arr.length);
  };
  const current = std(rets.slice(-window));
  const history = [];
  for (let end = window; end <= rets.length; end += 1) history.push(std(rets.slice(end - window, end)));
  const below = history.filter((v) => v <= current).length;
  return [current, history.length ? below / history.length : 0.5];
}

export function envState(bars, indicators, cursor, factors) {
  const market = factors ? factorStrength(factors.marketRet, cursor) : unavailable('未导入指数数据');
  const sector = factors ? factorStrength(factors.sectorRet, cursor) : unavailable('未导入板块数据');

  const vr = volumeRatio(bars, indicators, cursor);
  const liqLabel = vr >= 1.8 ? '放量' : vr <= 0.55 ? '缩量' : '常态';
  const liquidity = { available: true, ratio: Number(vr.toFixed(2)), label: liqLabel };

  const [rv, pct] = realizedVol(bars, cursor);
  const volLabel = pct >= 0.75 ? '高波动' : pct <= 0.25 ? '低波动' : '常态';
  const volatility = { available: true, rv20: Number((rv * 100).toFixed(2)), percentile: Number(pct.toFixed(2)), label: volLabel };

  let gaps = 0;
  let maxGap = 0;
  for (let t = Math.max(1, cursor - 9); t <= cursor; t += 1) {
    const gap = bars[t].o / bars[t - 1].c - 1;
    if (Math.abs(gap) >= 0.02) {
      gaps += 1;
      maxGap = Math.max(maxGap, Math.abs(gap));
    }
  }
  const eventRisk = {
    available: true,
    gaps10: gaps,
    maxGapPct: Number((maxGap * 100).toFixed(2)),
    label: gaps >= 1 ? '事件扰动偏高' : '平稳',
  };

  let tailwind;
  let source;
  if (factors) {
    const ms = market.strength;
    const ss = sector.strength;
    tailwind =
      0.45 * ms +
      0.25 * ss +
      0.15 * clamp((vr - 1) / 1, -0.6, 0.6) -
      0.2 * Math.max(0, (pct - 0.5) * 2);
    if (gaps >= 1) tailwind -= 0.1;
    source = 'factor';
  } else {
    const ma20 = indicators.ma20[cursor];
    const ma60 = indicators.ma60[cursor];
    const close = bars[cursor].c;
    let selfTrend = 0;
    if (ma20 && ma60) {
      selfTrend = clamp((close / ma20 - 1) / 0.06, -1, 1) * 0.5 + clamp((ma20 / ma60 - 1) / 0.06, -1, 1) * 0.5;
    }
    tailwind = 0.6 * selfTrend - 0.25 * Math.max(0, (pct - 0.5) * 2) - (gaps >= 1 ? 0.1 : 0);
    source = 'self';
  }
  tailwind = clamp(tailwind, -1, 1);

  let weather;
  if (pct >= 0.85 || gaps >= 2) {
    weather = { code: 'storm', label: '风暴', hint: '波动或事件扰动显著升高，技术信号参考价值下降，仓位与止损都应更保守。' };
  } else if (tailwind >= 0.3) {
    weather = { code: 'tailwind', label: '顺风', hint: '外部环境偏有利，趋势型信号更容易兑现，但仍需警惕预期已提前反映。' };
  } else if (tailwind <= -0.3) {
    weather = { code: 'headwind', label: '逆风', hint: '外部环境偏不利，同样的形态更容易失败，逆势买入需要更强的依据。' };
  } else {
    weather = { code: 'sideways', label: '震荡', hint: '环境方向不明，突破与趋势信号的可靠性下降，等待确认比抢先手更重要。' };
  }

  return {
    source,
    market,
    sector,
    liquidity,
    volatility,
    eventRisk,
    tailwind: Number(tailwind.toFixed(3)),
    weather,
    cards: ['market', 'sector', 'liquidity', 'volatility', 'event_risk'],
    note:
      source === 'factor'
        ? '大盘与板块读数来自本局行情的因子分解，仅用于训练环境感知。'
        : '未导入指数与板块数据，环境读数仅基于个股自身的趋势、量能与波动。',
  };
}

export function segmentAttribution(bars, factors, start, end) {
  if (end <= start) return { available: false, totalPct: 0 };
  const total = bars[end].c / bars[start].c - 1;
  if (!factors) {
    return {
      available: false,
      totalPct: Number((total * 100).toFixed(2)),
      note: '未导入指数与板块数据，无法做市场/板块归因。',
    };
  }
  let mSum = 0;
  let sSum = 0;
  for (let i = start + 1; i <= end; i += 1) {
    mSum += factors.marketRet[i] || 0;
    sSum += factors.sectorRet[i] || 0;
  }
  const marketLog = factors.betaMarket * mSum;
  const sectorLog = factors.betaSector * sSum;
  const totalLog = Math.log(1 + total);
  const idioLog = totalLog - marketLog - sectorLog;
  const parts = {
    market: Math.exp(marketLog) - 1,
    sector: Math.exp(sectorLog) - 1,
    idiosyncratic: Math.exp(idioLog) - 1,
  };
  const dominant = Object.keys(parts).reduce((a, b) => (Math.abs(parts[b]) > Math.abs(parts[a]) ? b : a));
  const labels = { market: '大盘环境', sector: '板块环境', idiosyncratic: '个股自身' };
  return {
    available: true,
    totalPct: Number((total * 100).toFixed(2)),
    marketPct: Number((parts.market * 100).toFixed(2)),
    sectorPct: Number((parts.sector * 100).toFixed(2)),
    idiosyncraticPct: Number((parts.idiosyncratic * 100).toFixed(2)),
    dominant,
    dominantLabel: labels[dominant],
  };
}
