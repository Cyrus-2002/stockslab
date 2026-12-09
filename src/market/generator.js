// 引擎 A：三层拟真行情生成器 + 六套经典剧本 + 有界因果切分 + 环境因子分解
import {
  FINAL_MAX,
  FINAL_MIN,
  FIRST_NODE_INDEX,
  NODE_COUNT,
  PRICE_MAX,
  PRICE_MIN,
  SEG_MAX,
  SEG_MIN,
  VISIBLE_MAX,
  VISIBLE_MIN,
  WARMUP_BARS,
} from '../config.js';
import { computeIndicators, supportResistance, volumeRatio } from '../indicators.js';
import { clamp, createRng, round2, softmax } from '../rng.js';
import { buildFundamentals } from './fundamentals.js';

export const ALIAS_POOL = [
  ['星河精工', '603'], ['云帆新材', '002'], ['青禾生物', '300'], ['北辰智控', '688'],
  ['海屿能源', '600'], ['远岫科技', '002'], ['长风装备', '601'], ['明澈光学', '300'],
  ['苍穹软件', '688'], ['松间制药', '600'], ['锦澜纺织', '002'], ['鲸落物流', '601'],
  ['霜叶新能', '300'], ['白鹭医疗', '603'], ['赤霄电子', '002'], ['青柠消费', '600'],
  ['玄鸟航空', '601'], ['潮汐数据', '688'],
];

const S = (o) => ({
  pathShape: 'linear',
  baseVol: 0.016,
  kappa: 0.12,
  phi: 0.06,
  boxBounds: null,
  gapEvent: null,
  volMult: 1,
  candleBias: 'normal',
  breakout: false,
  panic: false,
  ...o,
});

export const SCRIPTS = {
  T1: {
    id: 'T1',
    name: '底部吸筹与主升派发（威科夫周期）',
    summary: '筑底 → 地量吸筹箱体 → 假跌破洗盘 → 倍量突破 → 缩量回踩 → 主升浪 → 高位滞涨破位。',
    stages: [
      S({ stageId: 't1_bottom', label: '筑底下跌', theoryId: 'ma_trend', anchorLabel: '下跌末段', barsRange: [16, 24], targetReturnRange: [-0.16, -0.08], pathShape: 'decel', baseVol: 0.022, kappa: 0.1, phi: 0.04, volMult: 0.9 }),
      S({ stageId: 't1_accum', label: '地量吸筹箱体', theoryId: 'volume_price', anchorLabel: '地量箱体', barsRange: [22, 32], targetReturnRange: [-0.02, 0.03], pathShape: 'box_wave', baseVol: 0.012, kappa: 0.26, phi: 0.02, boxBounds: [-0.05, 0.06], volMult: 0.55 }),
      S({ stageId: 't1_spring', label: '假跌破洗盘（Spring）', theoryId: 'panic_hammer', anchorLabel: '假跌破洗盘', barsRange: [8, 12], targetReturnRange: [-0.07, -0.03], baseVol: 0.02, kappa: 0.2, boxBounds: [-0.11, 0.02], volMult: 0.8, candleBias: 'hammer', panic: true }),
      S({ stageId: 't1_sos', label: '倍量突破（SOS）', theoryId: 'box_breakout', anchorLabel: '倍量突破', barsRange: [8, 12], targetReturnRange: [0.08, 0.14], pathShape: 'accel', baseVol: 0.02, kappa: 0.12, volMult: 2.2, candleBias: 'breakout_bull', breakout: true }),
      S({ stageId: 't1_lps', label: '缩量回踩（LPS）', theoryId: 'ma_pullback', anchorLabel: '缩量回踩', barsRange: [10, 14], targetReturnRange: [-0.04, 0], pathShape: 'box_wave', baseVol: 0.012, kappa: 0.22, volMult: 0.6 }),
      S({ stageId: 't1_markup', label: '主升浪', theoryId: 'ma_trend', anchorLabel: '主升浪', barsRange: [26, 36], targetReturnRange: [0.22, 0.38], pathShape: 'accel', baseVol: 0.02, kappa: 0.08, phi: 0.15, volMult: 1.6, candleBias: 'breakout_bull' }),
      S({ stageId: 't1_distribution', label: '高位放量滞涨破位', theoryId: 'bear_divergence', anchorLabel: '高位滞涨破位', barsRange: [18, 26], targetReturnRange: [-0.2, -0.08], pathShape: 'decel', baseVol: 0.022, kappa: 0.1, volMult: 1.9, candleBias: 'shooting_star' }),
    ],
    branches: [{ id: 'base', label: '标准路径', prob: 1 }],
  },
  T2: {
    id: 'T2',
    name: '均线多头趋势与缩量回踩',
    summary: '起涨 → 多头首波 → 两次缩量回踩 MA20 → 分叉：续涨主升 / 放量破 MA20 转弱。',
    stages: [
      S({ stageId: 't2_start', label: '起涨', theoryId: 'ma_trend', anchorLabel: '起涨', barsRange: [14, 20], targetReturnRange: [0.05, 0.1], pathShape: 'accel', baseVol: 0.016, volMult: 1.2 }),
      S({ stageId: 't2_wave1', label: '多头首波', theoryId: 'ma_trend', anchorLabel: '多头首波', barsRange: [18, 26], targetReturnRange: [0.1, 0.18], baseVol: 0.018, phi: 0.12, volMult: 1.4, candleBias: 'breakout_bull' }),
      S({ stageId: 't2_pull1', label: '缩量回踩 MA20', theoryId: 'ma_pullback', anchorLabel: '缩量回踩', barsRange: [10, 14], targetReturnRange: [-0.05, -0.01], pathShape: 'box_wave', baseVol: 0.011, kappa: 0.22, volMult: 0.6 }),
      S({ stageId: 't2_wave2', label: '二次上攻', theoryId: 'ma_trend', anchorLabel: '二次上攻', barsRange: [14, 20], targetReturnRange: [0.06, 0.12], pathShape: 'accel', baseVol: 0.017, volMult: 1.3, candleBias: 'breakout_bull' }),
      S({ stageId: 't2_pull2', label: '二次缩量回踩', theoryId: 'ma_pullback', anchorLabel: '二次回踩', barsRange: [10, 14], targetReturnRange: [-0.04, -0.01], pathShape: 'box_wave', baseVol: 0.011, kappa: 0.22, volMult: 0.6 }),
    ],
    branches: [
      {
        id: 'continue', label: '续涨主升', prob: 0.68,
        stages: [S({ stageId: 't2_markup', label: '主升浪延续', theoryId: 'ma_trend', anchorLabel: '主升浪', barsRange: [30, 40], targetReturnRange: [0.2, 0.34], pathShape: 'accel', baseVol: 0.02, phi: 0.15, volMult: 1.7, candleBias: 'breakout_bull' })],
      },
      {
        id: 'break', label: '放量破 MA20 转弱', prob: 0.32,
        stages: [S({ stageId: 't2_break', label: '放量跌破 MA20', theoryId: 'ma_trend', anchorLabel: '放量破位', barsRange: [28, 38], targetReturnRange: [-0.22, -0.1], pathShape: 'decel', baseVol: 0.023, kappa: 0.1, volMult: 1.8, candleBias: 'bear_engulf' })],
      },
    ],
    tail: S({ stageId: 't2_tail', label: '尾声震荡', theoryId: 'volume_price', anchorLabel: '尾声震荡', barsRange: [10, 16], targetReturnRange: [-0.03, 0.04], pathShape: 'box_wave', baseVol: 0.013, kappa: 0.25, volMult: 0.8 }),
  },
  T3: {
    id: 'T3',
    name: '箱体突破与诱多陷阱（真假突破）',
    summary: '宽幅箱体 → 冲顶倍量突破 → 同源前缀分叉：假突破砸穿箱底 / 真突破回踩站稳主升。',
    stages: [
      S({ stageId: 't3_box', label: '宽幅箱体', theoryId: 'box_breakout', anchorLabel: '宽幅箱体', barsRange: [34, 46], targetReturnRange: [-0.02, 0.03], pathShape: 'box_wave', baseVol: 0.014, kappa: 0.3, phi: 0.02, boxBounds: [-0.08, 0.09], volMult: 0.8 }),
      S({ stageId: 't3_breakout', label: '冲顶倍量突破', theoryId: 'box_breakout', anchorLabel: '倍量冲顶', barsRange: [8, 12], targetReturnRange: [0.07, 0.12], pathShape: 'accel', baseVol: 0.019, volMult: 2.3, candleBias: 'breakout_bull', breakout: true }),
    ],
    branches: [
      {
        id: 'fake', label: '假突破诱多', prob: 0.55,
        stages: [S({ stageId: 't3_fake', label: '假突破诱多 · 大阴反包', theoryId: 'box_breakout', anchorLabel: '大阴反包砸穿箱底', barsRange: [26, 36], targetReturnRange: [-0.26, -0.14], pathShape: 'decel', baseVol: 0.024, kappa: 0.1, volMult: 1.9, candleBias: 'bear_engulf' })],
      },
      {
        id: 'real', label: '真突破回踩主升', prob: 0.45,
        stages: [
          S({ stageId: 't3_retest', label: '回踩箱顶站稳', theoryId: 'ma_pullback', anchorLabel: '回踩箱顶', barsRange: [10, 14], targetReturnRange: [-0.04, 0], pathShape: 'box_wave', baseVol: 0.012, kappa: 0.24, volMult: 0.65 }),
          S({ stageId: 't3_markup', label: '主升浪', theoryId: 'ma_trend', anchorLabel: '主升浪', barsRange: [26, 36], targetReturnRange: [0.2, 0.32], pathShape: 'accel', baseVol: 0.02, phi: 0.14, volMult: 1.7, candleBias: 'breakout_bull' }),
        ],
      },
    ],
    tail: S({ stageId: 't3_tail', label: '尾声震荡', theoryId: 'volume_price', anchorLabel: '尾声震荡', barsRange: [10, 16], targetReturnRange: [-0.03, 0.04], pathShape: 'box_wave', baseVol: 0.013, kappa: 0.25, volMult: 0.8 }),
  },
  T4: {
    id: 'T4',
    name: '双底反转与底背离（W 底）',
    summary: '下跌 → 左底止跌 → 缩量微新低右底（MACD 底背离）→ 放量破颈线回踩主升。',
    stages: [
      S({ stageId: 't4_down', label: '下跌段', theoryId: 'ma_trend', anchorLabel: '下跌段', barsRange: [22, 30], targetReturnRange: [-0.22, -0.12], pathShape: 'decel', baseVol: 0.022, kappa: 0.1, volMult: 1.2 }),
      S({ stageId: 't4_left', label: '左底止跌', theoryId: 'bull_divergence', anchorLabel: '左底止跌', barsRange: [10, 14], targetReturnRange: [0.02, 0.06], pathShape: 'box_wave', baseVol: 0.014, kappa: 0.24, volMult: 0.8 }),
      S({ stageId: 't4_right', label: '缩量微新低右底', theoryId: 'bull_divergence', anchorLabel: '右底 · MACD 底背离', barsRange: [14, 20], targetReturnRange: [-0.07, -0.02], pathShape: 'box_wave', baseVol: 0.011, kappa: 0.26, volMult: 0.55, candleBias: 'hammer' }),
      S({ stageId: 't4_neck', label: '放量突破颈线', theoryId: 'box_breakout', anchorLabel: '放量破颈线', barsRange: [10, 14], targetReturnRange: [0.08, 0.14], pathShape: 'accel', baseVol: 0.019, volMult: 2.2, candleBias: 'breakout_bull', breakout: true }),
      S({ stageId: 't4_retest', label: '回踩颈线', theoryId: 'ma_pullback', anchorLabel: '回踩颈线', barsRange: [10, 14], targetReturnRange: [-0.04, 0], pathShape: 'box_wave', baseVol: 0.012, kappa: 0.24, volMult: 0.65 }),
      S({ stageId: 't4_markup', label: '主升浪', theoryId: 'ma_trend', anchorLabel: '主升浪', barsRange: [28, 38], targetReturnRange: [0.2, 0.34], pathShape: 'accel', baseVol: 0.02, phi: 0.14, volMult: 1.6, candleBias: 'breakout_bull' }),
    ],
    branches: [{ id: 'base', label: '标准路径', prob: 1 }],
  },
  T5: {
    id: 'T5',
    name: '顶部滞涨与顶背离派发（M 头）',
    summary: '上涨 → 左顶冲高 → 回踩颈线 → 右顶顶背离滞涨 → 放量破颈线 → 弱反抽失败主跌。',
    stages: [
      S({ stageId: 't5_up', label: '上涨段', theoryId: 'ma_trend', anchorLabel: '上涨段', barsRange: [24, 32], targetReturnRange: [0.14, 0.24], baseVol: 0.018, phi: 0.1, volMult: 1.4 }),
      S({ stageId: 't5_left', label: '左顶冲高', theoryId: 'bear_divergence', anchorLabel: '左顶长上影', barsRange: [10, 14], targetReturnRange: [0.04, 0.09], pathShape: 'accel', baseVol: 0.019, volMult: 1.9, candleBias: 'shooting_star' }),
      S({ stageId: 't5_neck', label: '回踩颈线', theoryId: 'ma_pullback', anchorLabel: '回踩颈线', barsRange: [12, 16], targetReturnRange: [-0.08, -0.03], pathShape: 'box_wave', baseVol: 0.014, kappa: 0.22, volMult: 0.75 }),
      S({ stageId: 't5_right', label: '右顶顶背离滞涨', theoryId: 'bear_divergence', anchorLabel: '右顶 · 顶背离', barsRange: [12, 18], targetReturnRange: [0.02, 0.06], pathShape: 'm_peak', baseVol: 0.016, kappa: 0.2, volMult: 1.2, candleBias: 'shooting_star' }),
      S({ stageId: 't5_break', label: '放量跌破颈线', theoryId: 'box_breakout', anchorLabel: '放量破颈线', barsRange: [10, 14], targetReturnRange: [-0.1, -0.05], pathShape: 'decel', baseVol: 0.022, volMult: 2, candleBias: 'bear_engulf' }),
      S({ stageId: 't5_down', label: '弱反抽失败 · 主跌', theoryId: 'ma_trend', anchorLabel: '主跌段', barsRange: [26, 36], targetReturnRange: [-0.24, -0.12], pathShape: 'decel', baseVol: 0.022, kappa: 0.1, volMult: 1.3 }),
    ],
    branches: [{ id: 'base', label: '标准路径', prob: 1 }],
  },
  T6: {
    id: 'T6',
    name: '极致缩量变盘与恐慌金针（布林收口）',
    summary: '震荡收敛 + 均线粘合 + 地量十字星 → 同源前缀分叉：放量上破主升 / 放量下破恐慌杀跌伴巨量金针。',
    stages: [
      S({ stageId: 't6_squeeze', label: '震荡收敛', theoryId: 'boll_squeeze', anchorLabel: '波动收敛', barsRange: [36, 48], targetReturnRange: [-0.02, 0.02], pathShape: 'box_wave', baseVol: 0.008, kappa: 0.35, phi: 0, boxBounds: [-0.04, 0.04], volMult: 0.45, candleBias: 'doji' }),
      S({ stageId: 't6_star', label: '地量十字星', theoryId: 'boll_squeeze', anchorLabel: '地量十字星', barsRange: [8, 12], targetReturnRange: [-0.01, 0.01], baseVol: 0.006, kappa: 0.35, volMult: 0.35, candleBias: 'doji' }),
    ],
    branches: [
      {
        id: 'up', label: '放量上破主升', prob: 0.5,
        stages: [
          S({ stageId: 't6_upbreak', label: '放量上破', theoryId: 'box_breakout', anchorLabel: '放量上破', barsRange: [10, 14], targetReturnRange: [0.06, 0.1], pathShape: 'accel', baseVol: 0.018, volMult: 2.4, candleBias: 'breakout_bull', breakout: true }),
          S({ stageId: 't6_markup', label: '主升浪', theoryId: 'ma_trend', anchorLabel: '主升浪', barsRange: [28, 38], targetReturnRange: [0.18, 0.3], pathShape: 'accel', baseVol: 0.019, phi: 0.14, volMult: 1.6, candleBias: 'breakout_bull' }),
        ],
      },
      {
        id: 'down', label: '放量下破恐慌杀跌', prob: 0.5,
        stages: [
          S({ stageId: 't6_downbreak', label: '放量下破 · 恐慌杀跌', theoryId: 'panic_hammer', anchorLabel: '恐慌杀跌', barsRange: [12, 18], targetReturnRange: [-0.16, -0.08], pathShape: 'decel', baseVol: 0.028, kappa: 0.1, volMult: 2.6, candleBias: 'bear_engulf' }),
          S({ stageId: 't6_hammer', label: '巨量金针反抽', theoryId: 'panic_hammer', anchorLabel: '巨量金针反抽', barsRange: [14, 20], targetReturnRange: [0.04, 0.1], pathShape: 'v_turn', baseVol: 0.02, kappa: 0.18, volMult: 2.8, candleBias: 'hammer', panic: true }),
        ],
      },
    ],
    tail: S({ stageId: 't6_tail', label: '尾声震荡', theoryId: 'volume_price', anchorLabel: '尾声震荡', barsRange: [10, 16], targetReturnRange: [-0.03, 0.04], pathShape: 'box_wave', baseVol: 0.013, kappa: 0.25, volMult: 0.8 }),
  },
};

function smooth(x) {
  return x * x * (3 - 2 * x);
}

function interp(u, points) {
  if (u <= points[0][0]) return points[0][1];
  for (let i = 0; i < points.length - 1; i += 1) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    if (u <= x1) {
      const w = x1 > x0 ? (u - x0) / (x1 - x0) : 0;
      return y0 + (y1 - y0) * smooth(w);
    }
  }
  return points[points.length - 1][1];
}

export function pathProgress(shape, u, waveK = 2) {
  const x = clamp(u, 0, 1);
  if (shape === 'linear') return x;
  if (shape === 'accel') return x ** 1.7;
  if (shape === 'decel') return 1 - (1 - x) ** 1.7;
  if (shape === 'box_wave') return x + 0.35 * Math.sin(2 * Math.PI * waveK * x);
  if (shape === 'v_turn') {
    if (x <= 0.45) return -0.6 * Math.sin((Math.PI * x) / 0.45);
    return ((x - 0.45) / 0.55) ** 1.3;
  }
  if (shape === 'm_peak') {
    return interp(x, [[0, 0], [0.3, 1], [0.5, 0.6], [0.75, 0.95], [1, 0.35]]);
  }
  return x;
}

function factorReturns(rng, n, baseVol, drift, shockProb) {
  const regimes = [];
  let t = 0;
  while (t < n) {
    let length = rng.int(22, 56);
    const kindRoll = rng.next();
    const kind = kindRoll < 0.38 ? 'up' : kindRoll < 0.68 ? 'flat' : 'down';
    let mu = (kind === 'up' ? drift : kind === 'down' ? -drift : 0) * rng.uniform(0.5, 1.6);
    let vol = baseVol * rng.uniform(0.7, 1.4);
    const shock = rng.chance(shockProb);
    if (shock) {
      length = rng.int(6, 12);
      mu = -0.004 * rng.uniform(0.6, 1.5);
      vol = baseVol * 2.1;
    }
    regimes.push({ start: t, length, kind, mu, vol });
    t += length;
  }
  const out = new Array(n).fill(0);
  let sigma = baseVol;
  let epsPrev = 0;
  for (let i = 0; i < n; i += 1) {
    const reg = regimes.find((r) => i >= r.start && i < r.start + r.length) || regimes[regimes.length - 1];
    const variance = 0.08 * reg.vol ** 2 + 0.1 * epsPrev ** 2 + 0.8 * sigma ** 2;
    sigma = clamp(Math.sqrt(variance), baseVol * 0.4, baseVol * 3.2);
    const eps = sigma * rng.normal();
    out[i] = reg.mu + eps;
    epsPrev = eps;
  }
  return out;
}

function allocateBars(rng, stages, total) {
  const scale = rng.uniform(0.85, 1.2);
  const lengths = stages.map((st) => {
    const [lo, hi] = st.barsRange;
    const raw = rng.uniform(lo, hi) * scale;
    return Math.round(clamp(raw, Math.max(5, lo * 0.7), hi * 1.35));
  });
  let diff = total - lengths.reduce((a, b) => a + b, 0);
  let guard = 0;
  while (diff !== 0 && guard < 4000) {
    guard += 1;
    const idx = rng.int(0, lengths.length - 1);
    const [lo, hi] = stages[idx].barsRange;
    const hardLo = Math.max(5, Math.floor(lo * 0.7));
    const hardHi = Math.floor(hi * 1.35);
    if (diff > 0 && lengths[idx] < hardHi) {
      lengths[idx] += 1;
      diff -= 1;
    } else if (diff < 0 && lengths[idx] > hardLo) {
      lengths[idx] -= 1;
      diff += 1;
    }
  }
  if (diff !== 0) lengths[lengths.length - 1] = Math.max(4, lengths[lengths.length - 1] + diff);
  return lengths;
}

function simulate(rng, plan, lengths, startPrice, v0, betaM, betaS, marketPath, sectorPath) {
  const total = lengths.reduce((a, b) => a + b, 0);
  const scriptCum = new Array(total).fill(0);
  const stageRecords = [];
  let idx = 0;
  plan.forEach((st, si) => {
    const length = lengths[si];
    const target = rng.uniform(...st.targetReturnRange);
    const waveK = rng.pick([1.5, 2, 2.5]);
    const prev = idx > 0 ? scriptCum[idx - 1] : 0;
    for (let j = 0; j < length; j += 1) {
      const u = (j + 1) / length;
      scriptCum[idx + j] = prev + target * pathProgress(st.pathShape, u, waveK);
    }
    stageRecords.push({
      stageId: st.stageId,
      label: st.label,
      theoryId: st.theoryId,
      anchorLabel: st.anchorLabel,
      from: idx,
      to: idx + length - 1,
      bars: length,
      targetReturn: Number(target.toFixed(4)),
      pathShape: st.pathShape,
      hidden: st.stageId === 'warmup',
    });
    idx += length;
  });

  const anchor = new Array(total).fill(0);
  for (let t = 0; t < total; t += 1) {
    anchor[t] = Math.log(startPrice) + scriptCum[t] + betaM * marketPath[t] + betaS * sectorPath[t];
  }

  const logP = new Array(total).fill(0);
  const rets = new Array(total).fill(0);
  const jumpArr = new Array(total).fill(0);
  const sigmaArr = new Array(total).fill(0);
  logP[0] = Math.log(startPrice);
  let sigma = plan[0].baseVol;
  let epsPrev = 0;
  let rPrev = 0;
  const stageOfBar = [];
  plan.forEach((st, si) => {
    for (let j = 0; j < lengths[si]; j += 1) stageOfBar.push(st);
  });

  for (let t = 1; t < total; t += 1) {
    const st = stageOfBar[t];
    const dpStar = anchor[t] - anchor[t - 1];
    const variance =
      0.07 * st.baseVol ** 2 +
      0.08 * epsPrev ** 2 +
      (epsPrev < 0 ? 0.06 * epsPrev ** 2 : 0) +
      0.82 * sigma ** 2;
    sigma = clamp(Math.sqrt(variance), 0.004, 0.055);
    const z = rng.normal();
    const u = rng.next();
    let eta = u < 0.9 ? 0.85 * z : 2 * z;
    eta = clamp(eta / 1.024817, -4.5, 4.5);

    let jump = 0;
    // 阶段事件跳空：突破/恐慌阶段更容易出现消息型缺口
    let gapProb = st.breakout ? 0.1 : st.panic ? 0.06 : 0.02;
    let gapLo = 0.025;
    let gapHi = 0.05;
    if (st.gapEvent) {
      gapProb = st.gapEvent.prob ?? 0.05;
      [gapLo, gapHi] = st.gapEvent.size ?? [0.025, 0.05];
    }
    if (rng.chance(gapProb)) {
      const mag = rng.uniform(gapLo, gapHi);
      jump = rng.chance(0.5) ? mag : -mag;
    }

    let rTentative = dpStar + st.kappa * (anchor[t] - logP[t - 1]) + st.phi * rPrev + sigma * eta + jump;
    if (st.boxBounds) {
      const [lo, hi] = st.boxBounds;
      const base = logP[t - 1];
      const predicted = base + rTentative;
      const strength = rng.uniform(0.55, 0.85);
      if (predicted > base + hi) rTentative -= strength * (predicted - (base + hi));
      else if (predicted < base + lo) rTentative += strength * (base + lo - predicted);
    }
    logP[t] = logP[t - 1] + rTentative;
    rets[t] = rTentative;
    jumpArr[t] = jump;
    sigmaArr[t] = sigma;
    epsPrev = sigma * eta + jump;
    rPrev = rTentative;
  }

  const bars = [];
  const closes = new Array(total).fill(0);
  const vols = new Array(total).fill(0);
  let prevClose = round2(startPrice);
  closes[0] = prevClose;
  vols[0] = v0;
  let volPrev = v0;
  let ma5VolPrev = v0;
  let recentHigh = prevClose;

  bars.push({
    i: 0,
    d: 'W01',
    o: prevClose,
    h: round2(prevClose * 1.006),
    l: round2(prevClose * 0.994),
    c: prevClose,
    v: Math.round(v0),
  });

  const recentMean = (t, window) => {
    const lo = Math.max(0, t - window);
    if (t <= lo) return closes[0];
    let sum = 0;
    for (let i = lo; i < t; i += 1) sum += closes[i];
    return sum / (t - lo);
  };

  for (let t = 1; t < total; t += 1) {
    const st = stageOfBar[t];
    const rT = rets[t];
    const sg = sigmaArr[t];
    const jump = jumpArr[t];

    let gap;
    if (jump !== 0) {
      const share = rng.uniform(0.7, 0.95);
      gap = jump * share + clamp(rng.normal() * 0.002, -0.004, 0.004);
    } else {
      gap = clamp(rng.normal() * 0.28 * sg + 0.12 * rets[t - 1], -0.015, 0.015);
    }
    let open = prevClose * Math.exp(gap);
    let close = prevClose * Math.exp(rT);
    const bias = st.candleBias;
    const priceRef = Math.max(open, close);
    const baseRange = Math.max(Math.abs(close - open), priceRef * sg * rng.uniform(0.5, 1.4));
    let up;
    let dn;
    if (bias === 'shooting_star') {
      up = rng.uniform(1.6, 2.8);
      dn = rng.uniform(0.05, 0.3);
    } else if (bias === 'hammer') {
      up = rng.uniform(0.05, 0.3);
      dn = rng.uniform(1.6, 2.8);
    } else if (bias === 'doji') {
      up = rng.uniform(0.5, 1.2);
      dn = rng.uniform(0.5, 1.2);
      if (Math.abs(rT) <= 0.014) open = close * (1 + rng.uniform(-0.0012, 0.0012));
    } else if (bias === 'breakout_bull') {
      up = rng.uniform(0.02, 0.15);
      dn = rng.uniform(0.1, 0.5);
    } else if (bias === 'bear_engulf') {
      up = rng.uniform(0.1, 0.45);
      dn = rng.uniform(0.02, 0.15);
    } else {
      up = rng.uniform(0.15, 0.9);
      dn = rng.uniform(0.15, 0.9);
    }
    let high = Math.max(open, close) + baseRange * up;
    let low = Math.min(open, close) - baseRange * dn;

    const limitUp = round2(prevClose * 1.1);
    const limitDown = Math.max(0.01, round2(prevClose * 0.9));
    const o = clamp(round2(open), limitDown, limitUp);
    let c = clamp(round2(close), limitDown, limitUp);
    let h = clamp(round2(high), limitDown, limitUp);
    let l = clamp(round2(low), limitDown, limitUp);
    let limitState = null;
    if (c >= limitUp) {
      h = limitUp;
      limitState = 'up';
    }
    if (c <= limitDown) {
      l = limitDown;
      limitState = 'down';
    }
    h = Math.max(h, o, c);
    l = Math.max(0.01, Math.min(l, o, c));

    const rngRatio = Math.abs(rT) / Math.max(sg, 1e-6);
    const rangeRatio = (h - l) / Math.max(prevClose * sg, 1e-6);
    let coup = 0;
    if (rT > 0 && c > o) coup += 0.22;
    else if (rT < 0 && c > recentMean(t, 20)) coup -= 0.38;
    if (Math.abs(rT) < 0.006 && c >= recentHigh * 0.98) coup += 0.6;

    let lnV =
      0.55 * Math.log(Math.max(volPrev, 1)) +
      0.45 * Math.log(Math.max(v0 * st.volMult, 1)) +
      0.24 * Math.min(rngRatio, 4) +
      0.18 * Math.min(rangeRatio, 4) +
      coup +
      0.16 * rng.normal();
    let vol = Math.min(Math.exp(lnV), 5.5 * v0);
    if (st.breakout || bias === 'breakout_bull') vol = Math.max(vol, rng.uniform(1.85, 2.6) * ma5VolPrev);
    if (st.panic || (bias === 'hammer' && rT < -0.01)) vol = Math.max(vol, rng.uniform(2.3, 3.6) * ma5VolPrev);
    // 事件跳空当日放量：缺口由消息驱动，量能必须同步放大
    if (Math.abs(gap) >= 0.02) vol = Math.max(vol, rng.uniform(1.5, 2.4) * ma5VolPrev);
    // 涨跌停日：一字板极度缩量，打开涨跌停则放量
    if (limitState === 'up') {
      if (o >= limitUp - 1e-9) vol *= rng.uniform(0.25, 0.45);
      else vol = Math.max(vol, rng.uniform(1.3, 2.2) * ma5VolPrev);
    } else if (limitState === 'down') {
      if (o <= limitDown + 1e-9) vol *= rng.uniform(0.25, 0.45);
      else vol = Math.max(vol, rng.uniform(1.2, 2.0) * ma5VolPrev);
    }
    // 缩量回踩必须真的缩量，避免「回踩」阶段反而放量
    if (st.theoryId === 'ma_pullback') vol = Math.min(vol, rng.uniform(0.5, 0.82) * ma5VolPrev);
    vol = Math.max(vol, 0.15 * v0);

    closes[t] = c;
    vols[t] = vol;
    logP[t] = Math.log(c);
    volPrev = vol;
    const from = Math.max(0, t - 4);
    let vsum = 0;
    for (let j = from; j <= t; j += 1) vsum += vols[j];
    ma5VolPrev = vsum / (t - from + 1);
    recentHigh = Math.max(recentHigh, h);

    bars.push({
      i: t,
      d: t >= WARMUP_BARS ? `D${String(t - WARMUP_BARS + 1).padStart(2, '0')}` : `W${String(t + 1).padStart(2, '0')}`,
      o,
      h,
      l,
      c,
      v: Math.round(vol),
    });
    prevClose = c;
  }
  return { bars, stageRecords };
}

export function enforceLimits(bars) {
  const out = [];
  let prevClose = null;
  for (const bar of bars) {
    let o = Number(bar.o);
    let h = Number(bar.h);
    let l = Number(bar.l);
    let c = Number(bar.c);
    if (prevClose !== null) {
      const limitUp = round2(prevClose * 1.1);
      const limitDown = Math.max(0.01, round2(prevClose * 0.9));
      o = clamp(round2(o), limitDown, limitUp);
      c = clamp(round2(c), limitDown, limitUp);
      h = clamp(round2(h), limitDown, limitUp);
      l = clamp(round2(l), limitDown, limitUp);
      if (c >= limitUp) h = limitUp;
      if (c <= limitDown) l = limitDown;
    } else {
      o = round2(o);
      h = round2(h);
      l = round2(l);
      c = round2(c);
    }
    h = Math.max(h, o, c);
    l = Math.max(0.01, Math.min(l, o, c));
    out.push({ ...bar, o, h, l, c });
    prevClose = c;
  }
  return out;
}

function normalizePriceRange(bars) {
  const nodeClose = bars[FIRST_NODE_INDEX].c;
  let scale = 1;
  if (nodeClose < PRICE_MIN) scale = (PRICE_MIN * 1.05) / Math.max(nodeClose, 0.01);
  else if (nodeClose > PRICE_MAX) scale = (PRICE_MAX * 0.95) / nodeClose;
  let minLow = Infinity;
  for (let i = WARMUP_BARS; i < bars.length; i += 1) minLow = Math.min(minLow, bars[i].l);
  if (minLow * scale < 2) scale = 2 / Math.max(minLow, 0.01);
  if (Math.abs(scale - 1) < 1e-6) return bars;
  const scaled = bars.map((bar) => ({
    ...bar,
    o: round2(bar.o * scale),
    h: round2(bar.h * scale),
    l: round2(bar.l * scale),
    c: round2(bar.c * scale),
  }));
  return enforceLimits(scaled);
}

function rngNoise(i) {
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 1.2;
}

// 复盘才标注的跳空事件：开盘缺口 + 当日量比。
export function detectGaps(bars, indicators) {
  const events = [];
  for (let i = WARMUP_BARS; i < bars.length; i += 1) {
    const prev = bars[i - 1];
    if (!prev) continue;
    const gap = bars[i].o / prev.c - 1;
    if (Math.abs(gap) < 0.015) continue;
    const vr = volumeRatio(bars, indicators, i);
    const direction = gap > 0 ? 'up' : 'down';
    const heavy = vr >= 1.5;
    events.push({
      barIndex: i,
      date: bars[i].d,
      gapPct: Number((gap * 100).toFixed(2)),
      direction,
      volumeRatio: Number(vr.toFixed(2)),
      label: `${direction === 'up' ? '向上' : '向下'}跳空${heavy ? ' · 当日放量' : ''}`,
    });
  }
  return events;
}

// 涨跌停日标注（复盘展示，盘中不单独暴露）。
export function detectLimitEvents(bars, indicators) {
  const events = [];
  for (let i = 1; i < bars.length; i += 1) {
    if (i < WARMUP_BARS) continue;
    const prevClose = bars[i - 1].c;
    const limitUp = round2(prevClose * 1.1);
    const limitDown = Math.max(0.01, round2(prevClose * 0.9));
    const bar = bars[i];
    let type = null;
    if (bar.c >= limitUp - 1e-9) type = 'limit_up';
    else if (bar.c <= limitDown + 1e-9) type = 'limit_down';
    if (!type) continue;
    const boundary = type === 'limit_up' ? limitUp : limitDown;
    events.push({
      barIndex: i,
      date: bar.d,
      type,
      oneWord: type === 'limit_up' ? bar.o >= limitUp - 1e-9 : bar.o <= limitDown + 1e-9,
      price: boundary,
      volumeRatio: Number(volumeRatio(bars, indicators, i).toFixed(2)),
      label: `${type === 'limit_up' ? '涨停' : '跌停'}${type === 'limit_up' ? (bar.o >= limitUp - 1e-9 ? '一字板' : '放量板') : (bar.o <= limitDown + 1e-9 ? '一字板' : '放量板')}`,
    });
  }
  return events;
}

// 3~6 条虚构消息时间线；只在复盘按 bar 出现顺序展示。
export function buildNewsTimeline(rng, bars, stages, fundamentals) {
  const last = bars.length - 1;
  const candidates = [];
  for (const stage of stages) {
    if (stage.hidden) continue;
    const barIndex = Math.max(stage.from, WARMUP_BARS);
    if (barIndex <= last) candidates.push(barIndex);
  }
  for (let i = WARMUP_BARS; i <= last; i += 1) {
    if (rng.chance(0.08)) candidates.push(i);
  }
  const unique = [...new Set(candidates)].sort((a, b) => a - b);
  if (!unique.length) return [];
  const count = Math.min(unique.length, rng.int(3, 6));
  const picked = [];
  const pool = [...unique];
  while (picked.length < count && pool.length) {
    const idx = rng.int(0, pool.length - 1);
    picked.push(pool.splice(idx, 1)[0]);
  }
  picked.sort((a, b) => a - b);
  const positive = fundamentals && fundamentals.trendCode === 'improving';
  const negative = fundamentals && fundamentals.trendCode === 'weakening';
  const companyTitles = ['发布季度经营简报', '披露重要合同进展', '召开业绩说明会', '公告产能建设进度'];
  const industryTitles = ['行业协会发布月度数据', '上游原材料价格更新', '同业公司公布扩产计划', '下游需求调研反馈'];
  const marketTitles = ['宏观数据公布', '外围市场隔夜波动', '公开市场操作到期', '汇率与商品价格变动'];
  const sentiments = [];
  if (positive) sentiments.push('positive', 'neutral', 'positive');
  else if (negative) sentiments.push('negative', 'neutral', 'negative');
  else sentiments.push('neutral', 'neutral', 'positive', 'negative');
  return picked.map((barIndex, i) => {
    const kindRoll = rng.next();
    const kind = kindRoll < 0.4 ? 'company' : kindRoll < 0.75 ? 'industry' : 'market';
    const titles = kind === 'company' ? companyTitles : kind === 'industry' ? industryTitles : marketTitles;
    const sentiment = rng.pick(sentiments);
    const title = rng.pick(titles);
    const body = sentiment === 'positive'
      ? '消息面偏正面，但只代表当时已公开的信息，不构成对后续价格的判断。'
      : sentiment === 'negative'
        ? '消息面偏负面，但只代表当时已公开的信息，不构成对后续价格的判断。'
        : '消息面中性，市场仍在等待更多确认。';
    return {
      barIndex,
      date: bars[barIndex].d,
      kind,
      sentiment,
      title,
      text: `${body}（虚构消息 #${i + 1}）`,
    };
  });
}

function nodeScore(bars, indicators, i, low, high) {
  let score = 0;
  const close = bars[i].c;
  const ma20 = indicators.ma20[i];
  if (ma20) {
    if (Math.abs(close - ma20) / ma20 < 0.012) score += 2.2;
    const prevMa20 = i > 0 ? indicators.ma20[i - 1] : null;
    const prevClose = i > 0 ? bars[i - 1].c : close;
    if (prevMa20 && (close - ma20) * (prevClose - prevMa20) < 0) score += 2.2;
  }
  const sr = supportResistance(bars, i, indicators.atr14[i]);
  for (const level of [...sr.supports, ...sr.resistances]) {
    if (Math.abs(close - level.price) / close < 0.008) {
      score += 2.5;
      break;
    }
  }
  const up = indicators.bollUp[i];
  const dn = indicators.bollLow[i];
  const bw = indicators.bollBw[i];
  if (up && dn && (Math.abs(close - up) / close < 0.01 || Math.abs(close - dn) / close < 0.01)) score += 2;
  if (bw !== null) {
    const window = indicators.bollBw.slice(Math.max(0, i - 19), i + 1).filter((v) => v !== null);
    if (window.length && bw <= Math.min(...window) + 1e-9) score += 2;
  }
  const vr = volumeRatio(bars, indicators, i);
  if (vr >= 1.8 || vr <= 0.55) score += 2.4;
  if (i > 0) {
    const dif = indicators.macdDif[i];
    const dea = indicators.macdDea[i];
    const pDif = indicators.macdDif[i - 1];
    const pDea = indicators.macdDea[i - 1];
    if ((dif - dea) * (pDif - pDea) < 0) score += 1.8;
  }
  if (Math.abs(indicators.macdHist[i]) < 0.02 * close) score += 1.8;
  const { o, h, l, c } = bars[i];
  const body = Math.abs(c - o);
  if (h - Math.max(o, c) >= 1.5 * body || Math.min(o, c) - l >= 1.5 * body) score += 1.6;
  if (i > 0) {
    const po = bars[i - 1].o;
    const pc = bars[i - 1].c;
    if (c > o && pc < po && c >= po && o <= pc) score += 1.6;
    if (c < o && pc > po && c <= po && o >= pc) score += 1.6;
  }
  const mid = (low + high) / 2;
  const half = Math.max((high - low) / 2, 1);
  score += 0.8 * (1 - Math.abs(i - mid) / half);
  score += rngNoise(i);
  return score;
}

export function buildNodes(bars, indicators, lastIndex) {
  const nodes = [FIRST_NODE_INDEX];
  const rng = createRng(Math.floor(lastIndex * 7919 + bars[0].c * 100));
  for (let k = 2; k <= NODE_COUNT; k += 1) {
    const prev = nodes[nodes.length - 1];
    const low = Math.max(prev + SEG_MIN, lastIndex - SEG_MAX * (NODE_COUNT + 1 - k));
    let high = Math.min(prev + SEG_MAX, lastIndex - SEG_MIN * (NODE_COUNT - k) - FINAL_MIN);
    if (high < low) high = low;
    const scores = [];
    for (let i = low; i <= high; i += 1) scores.push(nodeScore(bars, indicators, i, low, high));
    const probs = softmax(scores, 1.2);
    nodes.push(low + rng.weightedIndex(probs));
  }
  return nodes;
}

function anchorScore(bars, indicators, i, theoryId) {
  const close = bars[i].c;
  const o = bars[i].o;
  const l = bars[i].l;
  const body = Math.abs(close - o);
  const vr = volumeRatio(bars, indicators, i);
  const ma20 = indicators.ma20[i];
  if (theoryId === 'ma_pullback') {
    const near = ma20 ? Math.abs(close - ma20) / ma20 : 1;
    return 1 / (1 + near * 100) + (vr <= 0.8 ? 1 : 0);
  }
  if (theoryId === 'box_breakout' || theoryId === 'volume_price') {
    return vr + (Math.abs(close - o) / close > 0.02 ? 1 : 0);
  }
  if (theoryId === 'panic_hammer') {
    const lower = Math.min(o, close) - l;
    return (lower / Math.max(body, 1e-6)) * 0.5 + vr * 0.5;
  }
  if (theoryId === 'bull_divergence' || theoryId === 'bear_divergence') {
    const dif = indicators.macdDif[i];
    const window = indicators.macdDif.slice(Math.max(0, i - 10), i + 1);
    const ref = theoryId === 'bull_divergence' ? Math.min(...window) : Math.max(...window);
    return Math.abs(dif - ref) / Math.max(Math.abs(dif), 1e-6);
  }
  if (theoryId === 'boll_squeeze') {
    const bw = indicators.bollBw[i];
    const window = indicators.bollBw.slice(Math.max(0, i - 19), i + 1).filter((v) => v !== null);
    if (!bw || !window.length) return 0;
    return 1 / (1e-6 + bw - Math.min(...window) + 0.0001);
  }
  if (theoryId === 'ma_trend') {
    const ma5 = indicators.ma5[i];
    const ma60 = indicators.ma60[i];
    if (!ma5 || !ma60) return 0;
    return (Math.abs(ma5 - ma60) / ma60) * 100;
  }
  return (Math.abs(close - o) / close) * 100;
}

function detectAnchors(bars, indicators, stages) {
  const anchors = [];
  for (const stage of stages) {
    if (stage.hidden) continue;
    let bestI = stage.from;
    let best = -1;
    for (let i = stage.from; i <= stage.to; i += 1) {
      const score = anchorScore(bars, indicators, i, stage.theoryId);
      if (score > best) {
        best = score;
        bestI = i;
      }
    }
    anchors.push({
      barIndex: bestI,
      theoryId: stage.theoryId,
      label: stage.anchorLabel,
      stageLabel: stage.label,
    });
  }
  return anchors;
}

export function generateMarket(seed, scriptId = null, exclude = []) {
  const rng = createRng(seed);
  const candidates = Object.keys(SCRIPTS).filter((id) => !exclude.includes(id));
  const pool = candidates.length ? candidates : Object.keys(SCRIPTS);
  const sid = scriptId && SCRIPTS[scriptId] ? scriptId : rng.pick(pool);
  const script = SCRIPTS[sid];

  let branch;
  if (script.branches.length === 1) branch = script.branches[0];
  else {
    const idx = rng.weightedIndex(script.branches.map((b) => b.prob));
    branch = script.branches[idx];
  }

  let stages = [...script.stages, ...(branch.stages || [])];
  if (script.tail) stages = [...stages, script.tail];

  const visible = rng.int(VISIBLE_MIN, VISIBLE_MAX);
  const warmupStage = S({
    stageId: 'warmup',
    label: '历史预热（不可见）',
    theoryId: 'ma_trend',
    anchorLabel: '预热',
    barsRange: [WARMUP_BARS, WARMUP_BARS],
    targetReturnRange: [-0.06, 0.06],
    pathShape: 'box_wave',
    baseVol: 0.014,
    kappa: 0.25,
    volMult: 0.8,
  });
  const plan = [warmupStage, ...stages];
  const lengths = [WARMUP_BARS, ...allocateBars(rng, stages, visible)];
  const total = lengths.reduce((a, b) => a + b, 0);

  const betaM = rng.uniform(0.55, 1.25);
  const betaS = rng.uniform(0.35, 0.95);
  const marketRet = factorReturns(rng, total, 0.0075, 0.001, 0.1);
  const rawSector = factorReturns(rng, total, 0.0085, 0.0012, 0.08);
  const rho = 0.6;
  const sectorRet = rawSector.map((v, i) => rho * marketRet[i] + Math.sqrt(1 - rho ** 2) * v);
  const cumsum = (arr) => {
    const out = new Array(arr.length).fill(0);
    let acc = 0;
    for (let i = 0; i < arr.length; i += 1) {
      acc += arr[i];
      out[i] = acc;
    }
    return out;
  };
  const marketPath = cumsum(marketRet);
  const sectorPath = cumsum(sectorRet);

  const startPrice = rng.uniform(PRICE_MIN, PRICE_MAX);
  const v0 = rng.int(15000, 60000);

  let { bars, stageRecords } = simulate(rng, plan, lengths, startPrice, v0, betaM, betaS, marketPath, sectorPath);
  bars = enforceLimits(bars);
  bars = normalizePriceRange(bars);
  const indicators = computeIndicators(bars);
  const nodes = buildNodes(bars, indicators, total - 1);
  const anchors = detectAnchors(bars, indicators, stageRecords);

  const [aliasName, prefix] = rng.pick(ALIAS_POOL);
  const alias = `${aliasName} ${prefix}${rng.int(100, 999)}`;
  const fundamentals = buildFundamentals(createRng((seed ^ 0x5f3759df) >>> 0), {
    scriptId: sid,
    branchId: branch.id,
    alias,
  });
  const gapEvents = detectGaps(bars, indicators);
  const limitEvents = detectLimitEvents(bars, indicators);
  const newsTimeline = buildNewsTimeline(createRng((seed ^ 0x27d4eb2f) >>> 0), bars, stageRecords, fundamentals);

  return {
    bars,
    nodes,
    scriptId: sid,
    scriptName: script.name,
    scriptSummary: script.summary,
    branchId: branch.id,
    branchLabel: branch.label,
    stages: stageRecords,
    anchors,
    fundamentals,
    gapEvents,
    limitEvents,
    newsTimeline,
    factors: {
      marketRet: marketRet.map((v) => Number(v.toFixed(6))),
      sectorRet: sectorRet.map((v) => Number(v.toFixed(6))),
      betaMarket: Number(betaM.toFixed(4)),
      betaSector: Number(betaS.toFixed(4)),
    },
    alias,
    seed,
    meta: { visibleBars: visible, totalBars: total, baseVolume: v0, startPrice: round2(startPrice) },
  };
}
