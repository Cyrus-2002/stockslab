// 技术模式纯核：状态推进、账务撮合、防剧透 DTO 与终局复盘组装
import {
  ALLOWED_RATIOS,
  DRAWDOWN_DANGER,
  DRAWDOWN_WARN,
  DISCLAIMER,
  INITIAL_CASH_CENTS,
  NODE_COUNT,
  PRE_BARS,
  WARMUP_BARS,
} from '../config.js';
import {
  accountDto,
  assertAllowedRatio,
  avgCostOf,
  executeBuy,
  executeSell,
  positionFromState,
  positionToState,
  previewBuy,
  previewSell,
  yuan,
} from '../account.js';
import { computeIndicators, sliceIndicators, supportResistance } from '../indicators.js';
import { buildAnalysis } from '../analysis.js';
import { envState, segmentAttribution } from '../market/environment.js';
import { liveSignals } from '../market/signals.js';
import { buildReview, finalizePosition } from '../review.js';

export const VISIBLE_START = WARMUP_BARS;
export const INDICATOR_KEYS = [
  'ma5', 'ma10', 'ma20', 'ma60', 'bollMid', 'bollUp', 'bollLow', 'bollBw', 'atr14',
  'volMa5', 'volMa10', 'macdDif', 'macdDea', 'macdHist', 'rsi6', 'rsi12', 'rsi24', 'kdjK', 'kdjD', 'kdjJ',
  'adx14', 'plusDI14', 'minusDI14', 'obv', 'weeklyMa5', 'weeklyMa10',
];
const FORBIDDEN_IN_PLAY_KEYS = new Set([
  'stages', 'anchors', 'reveal', 'script', 'scriptId', 'scriptName', 'branchId', 'branchLabel',
  'factors', 'review', 'symbol', 'realSymbol', 'realName', 'realMarket', 'dateRange', 'yearRange',
  'envByNode', 'attributionByNode', 'fullBars', 'futureBars', 'hiddenBars',
  'gapEvents', 'limitEvents', 'newsTimeline', 'fundamentalTech',
]);

export class DecisionError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export class LeakError extends Error {}

function pushPoint(points, index, equityCents) {
  let peak = 0;
  for (const p of points) peak = Math.max(peak, Math.round(p.equity * 100));
  if (!points.length) peak = equityCents;
  peak = Math.max(peak, equityCents);
  const dd = peak > 0 ? (peak - equityCents) / peak : 0;
  const point = { i: index, equity: yuan(equityCents), drawdown: Number((dd * 100).toFixed(2)) };
  points.push(point);
  return dd;
}

function initialCurve(state, equityCents, index) {
  state.equityPoints = [{ i: index, equity: yuan(equityCents), drawdown: 0 }];
}

export function createState(market, mode, feesEnabled, source) {
  const bars = market.bars;
  const nodes = market.nodes;
  const indicators = computeIndicators(bars);
  const envByNode = {};
  nodes.forEach((barIndex, idx) => {
    envByNode[String(idx + 1)] = envState(bars, indicators, barIndex, market.factors || null);
  });
  const position = positionFromState({
    initialCashCents: INITIAL_CASH_CENTS,
    cashCents: INITIAL_CASH_CENTS,
    shares: 0,
    costBasisMicro: 0,
    realizedPnlMicro: 0,
    feesEnabled,
  });
  const state = {
    version: 1,
    source,
    mode,
    feesEnabled,
    alias: market.alias,
    bars,
    nodes,
    cursor: nodes[0],
    nodeIndex: 1,
    status: 'DECIDING',
    position: positionToState(position),
    decisions: [],
    equityPoints: [],
    envByNode,
    stages: market.stages || [],
    anchors: market.anchors || [],
    factors: market.factors || null,
    fundamentals: market.fundamentals || null,
    newsTimeline: market.newsTimeline || [],
    gapEvents: market.gapEvents || [],
    limitEvents: market.limitEvents || [],
    reveal: market.reveal || {
      kind: 'script',
      scriptId: market.scriptId,
      scriptName: market.scriptName,
      branchLabel: market.branchLabel,
      summary: market.scriptSummary || '',
    },
    drawdownAlerts: { warn: false, danger: false },
    endedEarly: false,
    endNode: NODE_COUNT,
    review: null,
  };
  initialCurve(state, position.cashCents, nodes[0]);
  return state;
}

export function rulesDto(feesEnabled) {
  return {
    initialCash: INITIAL_CASH_CENTS / 100,
    lotSize: 100,
    limitPct: 10,
    feesEnabled,
    commissionRate: feesEnabled ? 0.00025 : 0,
    commissionMin: feesEnabled ? 5 : 0,
    stampRate: feesEnabled ? 0.0005 : 0,
    slippage: feesEnabled ? 0.001 : 0,
    ratios: ALLOWED_RATIOS,
    nodeCount: NODE_COUNT,
    preBars: PRE_BARS,
    drawdownWarnPct: DRAWDOWN_WARN * 100,
    drawdownDangerPct: DRAWDOWN_DANGER * 100,
    disclaimer: DISCLAIMER,
  };
}

function decisionDto(dec) {
  return {
    nodeIndex: dec.nodeIndex,
    action: dec.action,
    ratio: dec.ratio ?? 1,
    barIndex: dec.barIndex,
    refPrice: dec.refPrice,
    dealPrice: dec.dealPrice,
    shares: dec.shares ?? 0,
    amount: dec.amount ?? 0,
    fee: dec.fee ?? 0,
    stamp: dec.stamp ?? 0,
    netIn: dec.netIn ?? 0,
    cashAfter: dec.cashAfter,
    sharesAfter: dec.sharesAfter,
    avgCostAfter: dec.avgCostAfter,
    realizedPnlAfter: dec.realizedPnlAfter,
    equityAfter: dec.equityAfter,
  };
}

export function inPlayDto(state) {
  const indicators = computeIndicators(state.bars);
  const cursor = state.cursor;
  const bars = state.bars;
  const price = bars[cursor].c;
  const sr = supportResistance(bars, cursor, indicators.atr14[cursor]);
  const env = state.envByNode[String(state.nodeIndex)] || envState(bars, indicators, cursor, state.factors);
  const analysis = buildAnalysis({
    bars,
    indicators,
    cursor,
    factors: state.factors || null,
    fundamentals: state.fundamentals || null,
  });
  const payload = {
    gameId: state.gameId || '',
    status: state.status,
    mode: state.mode,
    source: state.source,
    stockAlias: state.alias,
    rules: rulesDto(Boolean(state.feesEnabled)),
    nodeIndex: state.nodeIndex,
    totalNodes: NODE_COUNT,
    cursor,
    visibleStart: VISIBLE_START,
    bars: bars.slice(VISIBLE_START, cursor + 1),
    indicators: sliceIndicators(indicators, VISIBLE_START, cursor),
    supportResistance: sr,
    liveSignals: state.mode === 'blind' ? [] : liveSignals(bars, indicators, cursor, sr),
    env,
    analysis,
    fundamentals: state.fundamentals || null,
    account: accountDto(positionFromState(state.position), price),
    equityPoints: state.equityPoints,
    decisions: state.decisions.map(decisionDto),
    nodes: state.nodes.map((b, i) => ({ nodeIndex: i + 1, barIndex: b })).filter((n) => n.barIndex <= cursor),
    drawdownAlert: null,
    disclaimer: DISCLAIMER,
  };
  assertNoLeak(payload, cursor);
  return payload;
}

function segmentFeedback(action, decision, bars, start, end, equityBefore, equityAfter) {
  const segRet = bars[end].c / bars[start].c - 1;
  const pnl = equityAfter - equityBefore;
  const pct = equityBefore ? (pnl / equityBefore) * 100 : 0;
  if (action === 'SELL') {
    if (segRet < 0) {
      return { kind: 'sold', mood: 'good', text: `卖出避险！躲过本段 ${(segRet * 100).toFixed(2)}% 下跌`, segmentReturnPct: Number((segRet * 100).toFixed(2)), pnl: Number(pnl.toFixed(2)), pnlPct: Number(pct.toFixed(2)) };
    }
    return { kind: 'sold', mood: 'miss', text: `本段继续上涨 ${(segRet * 100).toFixed(2)}%（已落袋）`, segmentReturnPct: Number((segRet * 100).toFixed(2)), pnl: Number(pnl.toFixed(2)), pnlPct: Number(pct.toFixed(2)) };
  }
  if (Number(decision.sharesAfter) > 0) {
    if (pnl > 0) {
      return { kind: 'holding', mood: 'good', text: `本段持仓浮盈 +¥${pnl.toLocaleString('zh-CN', { maximumFractionDigits: 0 })} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`, segmentReturnPct: Number((segRet * 100).toFixed(2)), pnl: Number(pnl.toFixed(2)), pnlPct: Number(pct.toFixed(2)) };
    }
    if (pnl < 0) {
      return { kind: 'holding', mood: 'bad', text: `本段持仓浮亏 -¥${Math.abs(pnl).toLocaleString('zh-CN', { maximumFractionDigits: 0 })} (${pct.toFixed(2)}%)`, segmentReturnPct: Number((segRet * 100).toFixed(2)), pnl: Number(pnl.toFixed(2)), pnlPct: Number(pct.toFixed(2)) };
    }
    return { kind: 'holding', mood: 'flat', text: '本段持仓持平', segmentReturnPct: Number((segRet * 100).toFixed(2)), pnl: 0, pnlPct: 0 };
  }
  return {
    kind: 'flat',
    mood: 'neutral',
    text: `本段走势 ${segRet >= 0 ? '+' : ''}${(segRet * 100).toFixed(2)}%（空仓观望）`,
    segmentReturnPct: Number((segRet * 100).toFixed(2)),
    pnl: 0,
    pnlPct: 0,
  };
}

export function applyDecision(state, nodeIndex, action, ratio) {
  if (state.status !== 'DECIDING') throw new DecisionError('GAME_NOT_DECIDING', '对局已结算，无法继续决策', 409);
  if (Number(nodeIndex) !== Number(state.nodeIndex)) {
    throw new DecisionError('NODE_MISMATCH', `当前节点为 ${state.nodeIndex}，提交的节点 ${nodeIndex} 不匹配`, 409);
  }
  if (!['BUY', 'SELL', 'HOLD'].includes(action)) throw new DecisionError('INVALID_ACTION', '未知的决策动作', 400);
  if (action !== 'HOLD' && !assertAllowedRatio(ratio)) {
    throw new DecisionError('INVALID_RATIO', '仓位比例只能是 25% / 50% / 100%', 400);
  }

  const bars = state.bars;
  const nodes = state.nodes;
  const barIndex = nodes[Number(nodeIndex) - 1];
  const price = bars[barIndex].c;
  const pos = positionFromState(state.position);
  const equityBeforeCents = pos.cashCents + pos.shares * Math.round(price * 100);
  const equityBefore = yuan(equityBeforeCents);

  let trade = null;
  if (action === 'BUY') {
    const preview = previewBuy(pos, price, ratio);
    if (!preview.affordable) {
      const reason = pos.shares > 0 ? '已满仓，无法继续买入' : '现金不足 1 手，无法买入';
      throw new DecisionError('BUY_REJECTED', reason, 409);
    }
    trade = executeBuy(pos, price, ratio);
  } else if (action === 'SELL') {
    if (pos.shares <= 0) throw new DecisionError('SELL_REJECTED', '当前空仓，无法卖出', 409);
    trade = executeSell(pos, price, ratio);
  }

  state.position = positionToState(pos);
  pushPoint(state.equityPoints, barIndex, pos.cashCents + pos.shares * Math.round(price * 100));

  const isLast = Number(nodeIndex) >= NODE_COUNT;
  const nextBar = isLast ? bars.length - 1 : nodes[Number(nodeIndex)];
  const segmentStart = barIndex + 1;
  const segmentEnd = nextBar;
  const segmentBars = bars.slice(segmentStart, segmentEnd + 1);
  const segmentPoints = [];
  let drawdownAlert = null;
  for (let i = segmentStart; i <= segmentEnd; i += 1) {
    const eq = pos.cashCents + pos.shares * Math.round(bars[i].c * 100);
    const dd = pushPoint(state.equityPoints, i, eq);
    segmentPoints.push(state.equityPoints[state.equityPoints.length - 1]);
    if (!state.drawdownAlerts.danger && dd >= DRAWDOWN_DANGER) {
      state.drawdownAlerts.danger = true;
      state.drawdownAlerts.warn = true;
      drawdownAlert = { level: 'danger', drawdownPct: Number((dd * 100).toFixed(2)), message: '相对历史最高净值回撤已达 15%，请注意风险（仅提示，不代客下单）' };
    } else if (!state.drawdownAlerts.warn && dd >= DRAWDOWN_WARN) {
      state.drawdownAlerts.warn = true;
      drawdownAlert = { level: 'warn', drawdownPct: Number((dd * 100).toFixed(2)), message: '相对历史最高净值回撤已达 8%，请留意仓位与止损（仅提示，不代客下单）' };
    }
  }

  const equityAfter = yuan(pos.cashCents + pos.shares * Math.round(bars[segmentEnd].c * 100));
  const decision = {
    nodeIndex: Number(nodeIndex),
    action,
    ratio: action === 'HOLD' ? 0 : Number(ratio),
    barIndex,
    refPrice: Number(price.toFixed(2)),
    equityBefore,
    equityAfter,
    shares: trade ? trade.shares : 0,
    dealPrice: trade ? trade.dealPrice : Number(price.toFixed(2)),
    amount: trade ? trade.amount : 0,
    fee: trade ? trade.fee : 0,
    stamp: trade ? trade.stamp : 0,
    netIn: trade ? trade.netIn : 0,
    cashAfter: trade ? trade.cashAfter : yuan(pos.cashCents),
    sharesAfter: pos.shares,
    avgCostAfter: trade ? trade.avgCostAfter : avgCostOf(pos),
    realizedPnlAfter: trade ? trade.realizedPnlAfter : yuan(Math.round(pos.realizedPnlMicro / 10000)),
  };
  state.decisions.push(decision);
  state.cursor = segmentEnd;
  state.nodeIndex = Number(nodeIndex) + 1;

  const indicators = computeIndicators(bars);
  const feedback = segmentFeedback(action, decision, bars, barIndex, segmentEnd, equityBefore, equityAfter);
  const attribution = segmentAttribution(bars, state.factors, barIndex, segmentEnd);
  const srEnd = supportResistance(bars, segmentEnd, indicators.atr14[segmentEnd]);
  const analysis = buildAnalysis({
    bars,
    indicators,
    cursor: segmentEnd,
    factors: state.factors || null,
    fundamentals: state.fundamentals || null,
  });

  const response = {
    status: isLast ? 'SETTLED' : 'DECIDING',
    nodeIndex: state.nodeIndex,
    nextNodeIndex: isLast ? null : state.nodeIndex,
    trade,
    segmentStart,
    segmentEnd,
    segmentBars,
    segmentIndicators: sliceIndicators(indicators, segmentStart, segmentEnd),
    supportResistance: srEnd,
    liveSignals: state.mode === 'blind' ? [] : liveSignals(bars, indicators, segmentEnd, srEnd),
    analysis,
    fundamentals: state.fundamentals || null,
    segmentEquityPoints: segmentPoints,
    segmentFeedback: feedback,
    segmentAttribution: attribution,
    drawdownAlert,
    account: accountDto(pos, bars[segmentEnd].c),
    env: isLast ? envState(bars, indicators, segmentEnd, state.factors) : state.envByNode[String(state.nodeIndex)] || null,
    decisions: state.decisions.map(decisionDto),
    equityPoints: state.equityPoints,
    nodes: state.nodes.map((b, i) => ({ nodeIndex: i + 1, barIndex: b })).filter((n) => n.barIndex <= segmentEnd),
    cursor: segmentEnd,
    totalNodes: NODE_COUNT,
  };

  if (isLast) {
    finalize(state, indicators);
    response.status = 'SETTLED';
    response.review = reviewDto(state, indicators);
  } else {
    assertNoLeak(response, segmentEnd);
  }
  return response;
}

export function settleEarly(state, nodeIndex = null) {
  if (state.status !== 'DECIDING') throw new DecisionError('GAME_NOT_DECIDING', '对局已结算', 409);
  const current = Number(state.nodeIndex);
  if (current < 2) throw new DecisionError('SETTLE_TOO_EARLY', '节点 1 之后才允许提前结算', 409);
  const endNode = nodeIndex === null || nodeIndex === undefined ? current : Number(nodeIndex);
  if (endNode !== current) throw new DecisionError('NODE_MISMATCH', `只能在当前节点 ${current} 提前结算`, 409);
  const indicators = computeIndicators(state.bars);
  state.endedEarly = true;
  state.endNode = current;
  finalize(state, indicators);
  return { status: 'SETTLED', review: reviewDto(state, indicators) };
}

function equityCurveWithBenchmark(state, settleIndex) {
  const bars = state.bars;
  const nodes = state.nodes;
  const p0 = bars[nodes[0]].c;
  const bh = {
    initialCashCents: INITIAL_CASH_CENTS,
    cashCents: INITIAL_CASH_CENTS,
    shares: 0,
    costBasisMicro: 0,
    realizedPnlMicro: 0,
    feesEnabled: Boolean(state.feesEnabled),
  };
  executeBuy(bh, p0, 1);
  const playerByBar = new Map(state.equityPoints.map((p) => [p.i, p]));
  const curve = [];
  for (let i = nodes[0]; i <= settleIndex; i += 1) {
    const player = playerByBar.get(i);
    curve.push({
      i,
      d: bars[i].d,
      equity: player ? player.equity : null,
      drawdown: player ? player.drawdown : null,
      bh: yuan(bh.cashCents + bh.shares * Math.round(bars[i].c * 100)),
    });
  }
  return curve;
}

function buildReviewPayload(state, indicators, settleIndex) {
  const bars = state.bars;
  const nodes = state.nodes;
  const attributionByNode = {};
  nodes.forEach((_, idx) => {
    const k = idx + 1;
    const start = nodes[idx];
    const end = idx + 1 < nodes.length ? nodes[idx + 1] : bars.length - 1;
    attributionByNode[String(k)] = segmentAttribution(bars, state.factors, start, end);
  });
  return buildReview({
    bars,
    indicators,
    nodes,
    decisions: state.decisions,
    settleIndex,
    endedEarly: Boolean(state.endedEarly),
    endNode: state.endNode ?? NODE_COUNT,
    feesEnabled: Boolean(state.feesEnabled),
    finalEquity: state.finalEquity,
    equityPoints: state.equityPoints,
    envByNode: state.envByNode,
    attributionByNode,
    stages: state.stages || [],
    anchors: state.anchors || [],
    factors: state.factors,
    fundamentals: state.fundamentals || null,
    newsTimeline: state.newsTimeline || [],
    gapEvents: state.gapEvents || [],
    limitEvents: state.limitEvents || [],
    analysis: buildAnalysis({
      bars,
      indicators,
      cursor: settleIndex,
      factors: state.factors || null,
      fundamentals: state.fundamentals || null,
    }),
    equityCurve: equityCurveWithBenchmark(state, settleIndex),
    signalTheoryIds: (state.lastSignals || []).map((s) => s.theoryId),
  });
}

export function finalize(state, indicators) {
  const bars = state.bars;
  let settleIndex = bars.length - 1;
  if (state.endedEarly) {
    settleIndex = state.nodes[Number(state.endNode) - 1];
    state.cursor = settleIndex;
  }
  const settlePrice = bars[settleIndex].c;
  const [position, trade] = finalizePosition(state.position, settlePrice);
  state.position = position;
  if (trade) state.forcedClose = trade;
  const pos = positionFromState(position);
  const settleCents = pos.cashCents + pos.shares * Math.round(settlePrice * 100);
  const lastPoint = state.equityPoints[state.equityPoints.length - 1];
  if (lastPoint && lastPoint.i === settleIndex) {
    let peak = 0;
    for (const p of state.equityPoints) peak = Math.max(peak, Math.round(p.equity * 100));
    peak = Math.max(peak, settleCents);
    state.equityPoints[state.equityPoints.length - 1] = {
      i: settleIndex,
      equity: yuan(settleCents),
      drawdown: peak > 0 ? Number((((peak - settleCents) / peak) * 100).toFixed(2)) : 0,
    };
  } else {
    pushPoint(state.equityPoints, settleIndex, settleCents);
  }
  state.status = 'SETTLED';
  state.finalEquity = yuan(settleCents);
  state.settleIndex = settleIndex;
  state.review = buildReviewPayload(state, indicators, settleIndex);
  return state.review;
}

export function reviewDto(state, indicators = null) {
  const ind = indicators || computeIndicators(state.bars);
  const bars = state.bars;
  const last = bars.length - 1;
  const settleIndex = Number(state.settleIndex ?? last);
  const summary = state.review || buildReviewPayload(state, ind, settleIndex);
  const analysis = buildAnalysis({
    bars,
    indicators: ind,
    cursor: settleIndex,
    factors: state.factors || null,
    fundamentals: state.fundamentals || null,
  });
  return {
    gameId: state.gameId || '',
    status: 'REVIEW',
    stockAlias: state.alias,
    mode: state.mode,
    source: state.source,
    rules: rulesDto(Boolean(state.feesEnabled)),
    visibleStart: VISIBLE_START,
    bars: bars.slice(VISIBLE_START, last + 1),
    indicators: sliceIndicators(ind, VISIBLE_START, last),
    nodes: state.nodes.map((b, i) => ({ nodeIndex: i + 1, barIndex: b })),
    decisions: state.decisions.map(decisionDto),
    stages: (state.stages || []).filter((s) => !s.hidden),
    anchors: state.anchors || [],
    reveal: state.reveal || {},
    summary,
    analysis,
    fundamentals: state.fundamentals || null,
    newsTimeline: (state.newsTimeline || []).filter((e) => e.barIndex <= last),
    gapEvents: (state.gapEvents || []).filter((e) => e.barIndex <= last),
    limitEvents: (state.limitEvents || []).filter((e) => e.barIndex <= last),
    account: accountDto(positionFromState(state.position), bars[settleIndex].c),
    disclaimer: DISCLAIMER,
  };
}

export function assertNoLeak(payload, cursor) {
  const maxLen = cursor - VISIBLE_START + 1;
  const walk = (node, path) => {
    if (node === null || node === undefined) return;
    if (Array.isArray(node)) {
      node.forEach((item, idx) => walk(item, `${path}[${idx}]`));
      return;
    }
    if (typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if (FORBIDDEN_IN_PLAY_KEYS.has(key)) throw new LeakError(`盘中响应包含禁止字段 ${path}.${key}`);
        if (key === 'i' && typeof value === 'number' && value > cursor) {
          throw new LeakError(`盘中响应包含未来 K 线索引 ${path}.i=${value} > cursor=${cursor}`);
        }
        if (INDICATOR_KEYS.includes(key) && Array.isArray(value) && value.length > maxLen) {
          throw new LeakError(`指标数组 ${path}.${key} 长度 ${value.length} 超过可见长度 ${maxLen}`);
        }
        walk(value, `${path}.${key}`);
      }
      return;
    }
    if (typeof node === 'string' && (node.includes('剧本') || node.includes('威科夫') || node.includes('分叉'))) {
      throw new LeakError(`盘中响应包含剧本线索：${path}=${node}`);
    }
  };
  walk(payload, 'root');
}
