// 终局复盘：四维盘感评分、零成交封顶、单节点评级、风格标签、环境感知与反事实对照
import { DRAWDOWN_DANGER, DRAWDOWN_WARN, INITIAL_CASH_CENTS, NODE_COUNT } from './config.js';
import {
  avgCostOf,
  buyAndHoldEquityCents,
  executeSell,
  positionFromState,
  positionToState,
  yuan,
} from './account.js';
import { volumeRatio } from './indicators.js';
import { buildAnalysis } from './analysis.js';
import { THEORY_DB } from './market/theories.js';

const clamp01 = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const f = (v) => Number(v) || 0;

function buildRounds(decisions, finalEquity, settleIndex) {
  const rounds = [];
  let current = null;
  for (const dec of decisions) {
    const sharesAfter = Number(dec.sharesAfter ?? 0);
    const equityAfter = f(dec.equityAfter);
    if (dec.action === 'BUY') {
      if (current === null) {
        current = {
          startBar: Number(dec.barIndex),
          startEquity: f(dec.equityBefore ?? equityAfter),
          minEquity: equityAfter,
          troughBar: Number(dec.barIndex),
          buys: 1,
          sells: 0,
          closedBy: null,
        };
      } else {
        current.buys += 1;
      }
    } else if (dec.action === 'SELL' && current !== null) {
      current.sells += 1;
      if (sharesAfter === 0) {
        current.closedBy = 'SELL';
        current.endBar = Number(dec.barIndex);
        current.endEquity = equityAfter;
        rounds.push(current);
        current = null;
      }
    }
    if (current !== null && equityAfter < current.minEquity) {
      current.minEquity = equityAfter;
      current.troughBar = Number(dec.barIndex);
    }
  }
  if (current !== null) {
    current.closedBy = 'SETTLE';
    current.endBar = settleIndex;
    current.endEquity = finalEquity;
    rounds.push(current);
  }
  return rounds.map((r) => {
    const start = r.startEquity > 0 ? r.startEquity : 1;
    return {
      ...r,
      returnPct: Number(((r.endEquity / start - 1) * 100).toFixed(2)),
      maxAdversePct: Number(((start - r.minEquity) / start * 100).toFixed(2)),
    };
  });
}

function refineRoundAdverse(rounds, equityPoints) {
  const byBar = new Map((equityPoints || []).map((p) => [Number(p.i), f(p.equity)]));
  for (const r of rounds) {
    let min = r.startEquity;
    const end = r.endBar === undefined ? r.startBar : r.endBar;
    for (let i = r.startBar; i <= end; i += 1) {
      if (byBar.has(i)) min = Math.min(min, byBar.get(i));
    }
    const start = r.startEquity > 0 ? r.startEquity : 1;
    r.minEquity = min;
    r.maxAdversePct = Number(((start - min) / start * 100).toFixed(2));
  }
  return rounds;
}

function holdingRatio(decisions, node1, settleIndex) {
  if (settleIndex <= node1) return 0;
  const byBar = new Map();
  for (const dec of decisions) byBar.set(Number(dec.barIndex), Number(dec.sharesAfter ?? 0));
  let shares = 0;
  let held = 0;
  for (let i = node1; i <= settleIndex; i += 1) {
    if (byBar.has(i)) shares = byBar.get(i);
    if (shares > 0) held += 1;
  }
  return held / (settleIndex - node1);
}

function gradeOf(score, hasBuy) {
  if (score >= 85 && hasBuy) return 'S';
  if (score >= 70) return 'A';
  if (score >= 55) return 'B';
  if (score >= 40) return 'C';
  return 'D';
}

const GRADE_LABEL = { S: '盘感出众', A: '盘感良好', B: '盘感初成', C: '盘感波动', D: '盘感迷失' };

function nodeGrade(action, chg10) {
  if (action === 'BUY') {
    if (chg10 >= 0.05) return '优';
    if (chg10 >= 0) return '良';
    if (chg10 >= -0.05) return '差';
    return '劣';
  }
  if (action === 'SELL') {
    if (chg10 <= -0.05) return '优';
    if (chg10 <= 0) return '良';
    if (chg10 <= 0.05) return '差';
    return '劣';
  }
  if (action === 'HOLD') {
    if (chg10 >= 0.03) return '优';
    if (chg10 <= -0.05) return '劣';
    return '良';
  }
  return '—';
}

function nodeComment(action, grade, chg10, env, stage) {
  const weather = (env.weather && env.weather.label) || '环境未知';
  const stageText = stage ? `当时处于「${stage.label}」阶段。` : '';
  const chgText = `其后 10 根 ${(chg10 * 100).toFixed(2)}%`;
  if (action === 'BUY') {
    if (grade === '优' || grade === '良') return `${stageText}在${weather}环境下买入，${chgText}，方向与当时环境/结构一致。`;
    return `${stageText}在${weather}环境下买入，${chgText}，属于逆环境或逆结构出手。`;
  }
  if (action === 'SELL') {
    if (grade === '优' || grade === '良') return `${stageText}在${weather}环境下卖出，${chgText}，规避了后续波动。`;
    return `${stageText}在${weather}环境下卖出，${chgText}，卖在了趋势延续段。`;
  }
  if (action === 'HOLD') {
    if (grade === '优') return `${stageText}在${weather}环境下继续持有，${chgText}，让趋势继续发酵。`;
    if (grade === '劣') return `${stageText}在${weather}环境下继续持有，${chgText}，承担了本可规避的下跌。`;
    return `${stageText}在${weather}环境下观望/持有，${chgText}。`;
  }
  return `${stageText}该节点没有产生决策。`;
}

function buildNodeReports(ctx) {
  const { bars, indicators, nodes, decisions, settleIndex, stages, envByNode, attributionByNode } = ctx;
  const byNode = new Map(decisions.map((d) => [Number(d.nodeIndex), d]));
  const reports = [];
  nodes.forEach((barIndex, idx) => {
    const k = idx + 1;
    const dec = byNode.get(k);
    const action = dec ? dec.action : 'NONE';
    const close = bars[barIndex].c;
    const reached = barIndex <= settleIndex;
    const future = Math.min(barIndex + 10, settleIndex);
    const chg10 = reached ? bars[future].c / close - 1 : 0;
    const grade = reached ? nodeGrade(action, chg10) : '—';
    const stage = stages.find((s) => s.from <= barIndex && barIndex <= s.to && !s.hidden) || null;
    const env = envByNode[String(k)] || {};
    const attribution = (attributionByNode || {})[String(k)] || null;
    reports.push({
      nodeIndex: k,
      barIndex,
      dateLabel: bars[barIndex].d,
      action,
      ratio: dec ? Number(dec.ratio ?? 0) : 0,
      price: Number(close.toFixed(2)),
      dealPrice: dec ? Number(dec.dealPrice) : null,
      shares: dec ? Number(dec.shares ?? 0) : 0,
      chg10Pct: reached ? Number((chg10 * 100).toFixed(2)) : null,
      grade,
      gradeLabel: grade,
      stage: stage ? { label: stage.label, theoryId: stage.theoryId, anchorLabel: stage.anchorLabel } : null,
      analysis: buildAnalysis({
        bars,
        indicators,
        cursor: barIndex,
        factors: ctx.factors || null,
        fundamentals: ctx.fundamentals || null,
      }),
      snapshot: {
        close: Number(close.toFixed(2)),
        ma20: indicators.ma20[barIndex] === null ? null : Number(indicators.ma20[barIndex].toFixed(2)),
        ma60: indicators.ma60[barIndex] === null ? null : Number(indicators.ma60[barIndex].toFixed(2)),
        rsi6: indicators.rsi6[barIndex] === null ? null : Number(indicators.rsi6[barIndex].toFixed(1)),
        macdHist: Number((indicators.macdHist[barIndex] || 0).toFixed(3)),
        volumeRatio: Number(volumeRatio(bars, indicators, barIndex).toFixed(2)),
        bollBwPct: indicators.bollBw[barIndex] === null ? null : Number((indicators.bollBw[barIndex] * 100).toFixed(2)),
      },
      env: {
        weather: env.weather ? env.weather.label : null,
        tailwind: env.tailwind,
        market: env.market ? env.market.label : null,
        sector: env.sector ? env.sector.label : null,
        liquidity: env.liquidity ? env.liquidity.label : null,
        volatility: env.volatility ? env.volatility.label : null,
      },
      segmentAttribution: reached ? attribution : null,
      comment: reached ? nodeComment(action, grade, chg10, env, stage) : '提前结算，未走到该节点。',
      nextNodeBarIndex: idx + 1 < nodes.length ? nodes[idx + 1] : settleIndex,
    });
  });
  return reports;
}

function styleTags(ctx, rounds, trades, alpha, holding, bhReturn, totalReturn) {
  const { bars, indicators, decisions } = ctx;
  const alerts = [];
  const styles = [];
  const abilities = [];
  let chase = 0;
  let panic = 0;
  let missProfit = 0;
  let goodExit = 0;
  let leftSide = 0;
  let trendBuy = 0;

  for (const dec of trades) {
    const i = Number(dec.barIndex);
    const close = bars[i].c;
    const ma20 = indicators.ma20[i];
    const ma60 = indicators.ma60[i];
    let priorHigh = close;
    let priorLow = close;
    for (let j = Math.max(0, i - 19); j < i; j += 1) {
      priorHigh = Math.max(priorHigh, bars[j].h);
      priorLow = Math.min(priorLow, bars[j].l);
    }
    const future = Math.min(i + 10, ctx.settleIndex ?? bars.length - 1);
    const chg10 = bars[future].c / close - 1;
    if (dec.action === 'BUY') {
      if (close >= priorHigh) chase += 1;
      if (ma20 && ma60 && close < ma60 && ma20 < ma60) leftSide += 1;
      if (ma20 && ma60 && close > ma20 && ma20 > ma60) trendBuy += 1;
    } else {
      if (close <= priorLow) panic += 1;
      if (chg10 > 0.05) missProfit += 1;
      if (chg10 <= -0.05) goodExit += 1;
    }
  }

  if (chase >= 1 && panic >= 1) {
    alerts.push({ id: 'chase_panic', label: '追涨杀跌警报', evidence: `在近 20 日高点买入 ${chase} 次、在近 20 日低点卖出 ${panic} 次` });
  }
  const stubborn = rounds.filter((r) => r.maxAdversePct >= 15 && r.returnPct <= -12);
  if (stubborn.length) {
    alerts.push({
      id: 'stubborn', label: '死扛亏损',
      evidence: `最大浮亏 ${Math.max(...stubborn.map((r) => r.maxAdversePct)).toFixed(1)}% 的回合最终亏损 ${Math.min(...stubborn.map((r) => r.returnPct)).toFixed(2)}%`,
    });
  }
  if (missProfit >= 2) alerts.push({ id: 'cut_winner', label: '拿不住利润', evidence: `${missProfit} 次卖出后 10 根仍上涨超过 5%` });
  if (trades.length >= 8) alerts.push({ id: 'overtrade', label: '过度交易', evidence: `有效成交 ${trades.length} 次` });

  if (leftSide >= 2) styles.push({ id: 'left_side', label: '左侧逆势抄底', evidence: `${leftSide} 次在均线空头排列时买入` });
  if (trendBuy >= 2) styles.push({ id: 'trend_hunter', label: '顺势趋势猎手', evidence: `${trendBuy} 次在均线多头排列时买入` });
  if (holding <= 0.25 && bhReturn < 0) {
    styles.push({ id: 'cash_shield', label: '空仓避险派', evidence: `持仓时间占比 ${(holding * 100).toFixed(0)}%，同期躺赢基准 ${(bhReturn * 100).toFixed(2)}%` });
  }
  if (goodExit >= 2) styles.push({ id: 'quick_stop', label: '止损果断', evidence: `${goodExit} 次卖出后 10 根下跌超过 5%` });
  if (trades.length === 0) {
    styles.push({ id: 'all_watch', label: '全程观望', evidence: '10 次决策均未成交，缺乏实战样本，建议小仓位试错' });
  }

  const ratios = [...new Set(decisions.filter((d) => d.action !== 'HOLD').map((d) => Number(d.ratio ?? 1)))];
  if (ratios.length > 1) {
    if (Math.max(...ratios) >= 1 && trades.length >= 2) {
      abilities.push({ id: 'all_in', label: '满仓梭哈型', evidence: `仓位比例使用 ${ratios.join(' / ')}，存在 100% 满仓操作` });
    }
    if (Math.min(...ratios) < 1 && totalReturn >= 0) {
      abilities.push({ id: 'batch', label: '稳健分批', evidence: `使用过 ${(Math.min(...ratios) * 100).toFixed(0)}% 分批仓位且总收益 ${(totalReturn * 100).toFixed(2)}%` });
    }
  }
  return [...alerts, ...styles, ...abilities].slice(0, 3);
}

function envSense(ctx) {
  const { decisions, envByNode } = ctx;
  const rows = [];
  for (const dec of decisions) {
    const k = String(dec.nodeIndex);
    const env = envByNode[k] || {};
    const e = f(env.tailwind);
    const action = dec.action;
    let align = 0;
    if (action === 'BUY') align = e;
    else if (action === 'SELL') align = -e;
    else align = -0.5 * e;
    rows.push({
      nodeIndex: Number(dec.nodeIndex),
      action,
      tailwind: Number(e.toFixed(3)),
      alignment: Number(align.toFixed(3)),
      weather: env.weather ? env.weather.label : null,
    });
  }
  if (!rows.length) return { score: 50, label: '环境感知一般', detail: '本局没有决策样本。', rows: [] };
  const mean = rows.reduce((a, b) => a + b.alignment, 0) / rows.length;
  const score = Math.round(clamp01(0.5 + mean) * 100);
  const label = score >= 70 ? '环境感知敏锐' : score >= 45 ? '环境感知一般' : '环境感知滞后';
  const best = rows.reduce((a, b) => (b.alignment > a.alignment ? b : a));
  const worst = rows.reduce((a, b) => (b.alignment < a.alignment ? b : a));
  const actionText = (a) => (a === 'BUY' ? '买入' : a === 'SELL' ? '卖出' : '观望');
  return {
    score,
    label,
    detail:
      `最契合环境的决策在节点 ${best.nodeIndex}（${actionText(best.action)}，${best.weather}），` +
      `最逆向的决策在节点 ${worst.nodeIndex}（${actionText(worst.action)}，${worst.weather}）。` +
      '该诊断不计入总分，只用于练习「先看环境，再看技术」。',
    rows,
    note: '环境顺风度来自本局因子分解；它描述的是已发生的价格环境，不是对未来的预测。',
  };
}

function counterfactual(ctx, bhReturn, totalReturn) {
  const { bars, nodes, settleIndex, envByNode } = ctx;
  const initial = INITIAL_CASH_CENTS / 100;
  let equity = initial;
  const plan = [];
  for (let k = 1; k <= nodes.length; k += 1) {
    const start = nodes[k - 1];
    const end = k < nodes.length ? nodes[k] : settleIndex;
    if (end <= start || end > settleIndex) break;
    const env = envByNode[String(k)] || {};
    const tailwind = f(env.tailwind);
    const segRet = bars[end].c / bars[start].c - 1;
    const hold = tailwind >= 0.15;
    if (hold) equity *= 1 + segRet;
    plan.push({
      nodeIndex: k,
      tailwind: Number(tailwind.toFixed(3)),
      weather: env.weather ? env.weather.label : null,
      action: hold ? '持有' : '空仓',
      segmentReturnPct: Number((segRet * 100).toFixed(2)),
    });
  }
  return {
    alwaysCashPct: 0,
    buyAndHoldPct: Number((bhReturn * 100).toFixed(2)),
    playerPct: Number((totalReturn * 100).toFixed(2)),
    envPolicyPct: Number(((equity / initial - 1) * 100).toFixed(2)),
    envPolicyPlan: plan,
    note: '环境过滤策略只使用每个节点当时可见的环境读数（顺风度 ≥ 0.15 才持有），不含任何未来信息；它是学习对照，不是收益承诺，也不代表可复制的收益。',
  };
}

function collectTheories(ctx, nodeReports) {
  const ids = [];
  const add = (id) => {
    if (id && !ids.includes(id)) ids.push(id);
  };
  for (const rep of nodeReports) if (rep.stage) add(rep.stage.theoryId);
  for (const anchor of ctx.anchors || []) add(anchor.theoryId);
  for (const id of ctx.signalTheoryIds || []) add(id);
  return ids.slice(0, 4);
}

function fundamentalTechView(fundamentals, analysis) {
  if (!fundamentals) {
    return {
      available: false,
      note: '历史回放模式没有基本面数据，本卡不编造任何财务数字。',
    };
  }
  const fCode = fundamentals.trendCode;
  const fLabel = fundamentals.trendLabel || (fCode === 'improving' ? '改善' : fCode === 'weakening' ? '走弱' : '平稳');
  const pCode = (analysis && analysis.trend && analysis.trend.daily && analysis.trend.daily.code) || 'range';
  const pLabel = (analysis && analysis.trend && analysis.trend.daily && analysis.trend.daily.label) || '震荡';
  let alignment = 'mixed';
  let headline = `基本面${fLabel}，价格${pLabel}`;
  let note = '基本面与价格节奏不一致时，应以价格已经发生的结构与失效条件为准。';
  if (fCode === 'improving' && pCode === 'down') {
    alignment = 'divergent';
    headline = '基本面改善，但价格处于下降趋势';
    note = '基本面不等于短期价格：经营改善可能已被提前反映，也可能被流动性或情绪压制。';
  } else if (fCode === 'weakening' && pCode === 'up') {
    alignment = 'divergent';
    headline = '基本面走弱，但价格处于上升趋势';
    note = '价格可能先于基本面反映预期，也可能包含情绪溢价；需要用失效条件约束风险。';
  } else if ((fCode === 'improving' && pCode === 'up') || (fCode === 'weakening' && pCode === 'down')) {
    alignment = 'aligned';
    headline = `基本面${fLabel}与价格${pLabel}同向`;
    note = '两者同向只描述当时已经发生的状态，不构成对未来的预测或建议。';
  }
  return {
    available: true,
    alignment,
    headline,
    note,
    caveat: fundamentals.caveat,
    fundamentalTrend: { code: fCode, label: fLabel },
    priceTrend: { code: pCode, label: pLabel },
    disclosure: fundamentals.disclosure,
  };
}

export function buildReview(ctx) {
  const { bars, nodes, decisions, settleIndex, endedEarly, endNode, feesEnabled } = ctx;
  const lastIndex = bars.length - 1;
  const initial = INITIAL_CASH_CENTS;
  const finalEquity = f(ctx.finalEquity);
  const totalReturn = finalEquity / (initial / 100) - 1;

  const p0 = bars[nodes[0]].c;
  const settlePrice = bars[settleIndex].c;
  const bhEquityCents = buyAndHoldEquityCents(initial, p0, settlePrice, feesEnabled);
  const bhEquity = yuan(bhEquityCents);
  const bhReturn = bhEquity / (initial / 100) - 1;
  const alpha = totalReturn - bhReturn;

  const equityPoints = ctx.equityPoints || [];
  const mdd = Math.max(...equityPoints.map((p) => f(p.drawdown)), 0) / 100;

  const trades = decisions.filter((d) => (d.action === 'BUY' || d.action === 'SELL') && Number(d.shares ?? 0) > 0);
  const rounds = refineRoundAdverse(buildRounds(decisions, finalEquity, settleIndex), equityPoints);
  const wins = rounds.filter((r) => r.returnPct > 0);
  const losses = rounds.filter((r) => r.returnPct < 0);
  const winRate = rounds.length ? wins.length / rounds.length : 0;
  const gainSum = wins.reduce((a, b) => a + b.returnPct, 0);
  const lossSum = Math.abs(losses.reduce((a, b) => a + b.returnPct, 0));
  const profitFactor = lossSum > 0 ? Number((gainSum / lossSum).toFixed(2)) : null;
  const holding = holdingRatio(decisions, nodes[0], settleIndex);

  const rDim = clamp01(0.5 + alpha / 0.3);
  const dDim = clamp01(1 - mdd / 0.3);
  const timingValues = [];
  for (const dec of trades) {
    const barIndex = Number(dec.barIndex);
    const future = Math.min(barIndex + 10, settleIndex);
    const futureClose = bars[future].c;
    const deal = f(dec.dealPrice);
    if (dec.action === 'BUY') timingValues.push(futureClose / deal - 1);
    else timingValues.push(deal / futureClose - 1);
  }
  const tRaw = timingValues.length ? timingValues.reduce((a, b) => a + b, 0) / timingValues.length : 0;
  const tDim = clamp01(0.5 + tRaw / 0.2);

  const penalties = [];
  let pDim = 1;
  const firstDdBar = equityPoints.find((p) => f(p.drawdown) >= 10);
  const soldAfterAlert = trades.some((d) => firstDdBar && Number(d.barIndex) > firstDdBar.i && d.action === 'SELL');
  if (firstDdBar && !soldAfterAlert && mdd >= 0.15) {
    pDim -= 0.3;
    penalties.push({ id: 'no_cut_after_alert', delta: -0.3, evidence: `回撤首次达 10% 后未减仓，终局最大回撤 ${(mdd * 100).toFixed(1)}%` });
  }
  if (trades.length >= 8 && alpha <= 0) {
    pDim -= 0.2;
    penalties.push({ id: 'overtrade', delta: -0.2, evidence: `有效成交 ${trades.length} 次且未跑赢躺赢基准（Alpha ${(alpha * 100).toFixed(2)}%）` });
  }
  const stubborn = rounds.filter((r) => r.maxAdversePct >= 15 && r.returnPct <= -12);
  if (stubborn.length) {
    pDim -= 0.2;
    penalties.push({ id: 'stubborn_loss', delta: -0.2, evidence: `存在浮亏超 15% 仍持有至结算的回合（最大浮亏 ${Math.max(...stubborn.map((r) => r.maxAdversePct)).toFixed(1)}%）` });
  }
  const firstDec = decisions[0];
  if (firstDec && firstDec.action === 'BUY' && f(firstDec.ratio ?? 1) >= 1) {
    const window = [];
    for (let i = nodes[0]; i <= Math.min(nodes[0] + 10, lastIndex); i += 1) window.push(bars[i].c);
    if (window.length && Math.min(...window) / window[0] - 1 < -0.1) {
      pDim -= 0.15;
      penalties.push({ id: 'all_in_first_node', delta: -0.15, evidence: `节点 1 满仓买入，其后 10 根最大回撤 ${((Math.min(...window) / window[0] - 1) * 100).toFixed(1)}%` });
    }
  }
  pDim = clamp01(pDim);

  const rawScore = Math.round(100 * (0.4 * rDim + 0.25 * dDim + 0.2 * tDim + 0.15 * pDim));
  let totalScore = rawScore;
  const caps = [];
  const zeroTrade = trades.length === 0;
  if (zeroTrade) {
    if (bhReturn <= -0.08) {
      totalScore = Math.min(totalScore, 75);
      caps.push({ id: 'zero_trade_bear', cap: 75, reason: '全程观望且市场单边下跌，避险有效但缺乏实战样本，总分封顶 75（最高 A 级）' });
    } else {
      totalScore = Math.min(totalScore, 55);
      caps.push({ id: 'zero_trade_flat', cap: 55, reason: '全程观望且未避开下跌，总分封顶 55（最高 B/C 级）' });
    }
  }
  const hasBuy = trades.some((d) => d.action === 'BUY');
  const grade = gradeOf(totalScore, hasBuy);

  const nodeReports = buildNodeReports(ctx);
  const theoryIds = collectTheories(ctx, nodeReports);

  return {
    finalEquity: Number(finalEquity.toFixed(2)),
    netPnl: Number((finalEquity - initial / 100).toFixed(2)),
    totalReturnPct: Number((totalReturn * 100).toFixed(2)),
    benchmark: {
      name: '买入躺赢（Buy & Hold）',
      entryPrice: Number(p0.toFixed(2)),
      settlePrice: Number(settlePrice.toFixed(2)),
      finalEquity: Number(bhEquity.toFixed(2)),
      returnPct: Number((bhReturn * 100).toFixed(2)),
      note: '同时间窗口、同样手续费口径：节点 1 收盘价全仓买入，结算价卖出。',
    },
    alphaPct: Number((alpha * 100).toFixed(2)),
    winRatePct: Number((winRate * 100).toFixed(2)),
    profitFactor,
    maxDrawdownPct: Number((mdd * 100).toFixed(2)),
    tradeCount: trades.length,
    roundCount: rounds.length,
    holdingRatioPct: Number((holding * 100).toFixed(2)),
    score: {
      total: totalScore,
      raw: rawScore,
      grade,
      gradeLabel: GRADE_LABEL[grade],
      dims: {
        return: { label: '收益能力', weight: 40, value: Number((rDim * 100).toFixed(1)), detail: `Alpha ${(alpha * 100).toFixed(2)}%` },
        drawdown: { label: '风控回撤', weight: 25, value: Number((dDim * 100).toFixed(1)), detail: `最大回撤 ${(mdd * 100).toFixed(1)}%` },
        timing: { label: '择时精准', weight: 20, value: Number((tDim * 100).toFixed(1)), detail: `买卖后 10 根平均优势 ${(tRaw * 100).toFixed(2)}%` },
        discipline: { label: '交易纪律', weight: 15, value: Number((pDim * 100).toFixed(1)), detail: `违规扣分 ${penalties.length} 项` },
      },
      penalties,
      caps,
    },
    tags: styleTags(ctx, rounds, trades, alpha, holding, bhReturn, totalReturn),
    envSense: envSense(ctx),
    counterfactual: counterfactual(ctx, bhReturn, totalReturn),
    nodes: nodeReports,
    theoryIds,
    theories: theoryIds.map((id) => THEORY_DB[id]).filter(Boolean),
    fundamentals: ctx.fundamentals || null,
    fundamentalTech: fundamentalTechView(ctx.fundamentals || null, ctx.analysis || null),
    newsTimeline: ctx.newsTimeline || [],
    gapEvents: ctx.gapEvents || [],
    limitEvents: ctx.limitEvents || [],
    endedEarly: Boolean(endedEarly),
    endNode: Number(endNode ?? NODE_COUNT),
    settleIndex,
    rounds: rounds.map((r) => ({
      startBar: r.startBar,
      endBar: r.endBar,
      returnPct: r.returnPct,
      maxAdversePct: r.maxAdversePct,
      closedBy: r.closedBy,
    })),
    equityCurve: ctx.equityCurve || [],
  };
}

export function finalizePosition(positionState, settleYuan) {
  const pos = positionFromState(positionState);
  let trade = null;
  if (pos.shares > 0) trade = executeSell(pos, settleYuan, 1);
  return [positionToState(pos), trade];
}

export { avgCostOf };
