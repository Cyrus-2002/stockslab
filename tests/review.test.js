import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_CASH_CENTS, NODE_COUNT } from '../src/config.js';
import { generateMarket } from '../src/market/generator.js';
import { applyDecision, createState, settleEarly } from '../src/tech/engine.js';

function marketFor(seed) {
  const market = generateMarket(seed);
  return {
    bars: market.bars,
    nodes: market.nodes,
    alias: market.alias,
    reveal: { kind: 'script', scriptId: market.scriptId, scriptName: market.scriptName, branchLabel: market.branchLabel, summary: market.scriptSummary },
    stages: market.stages,
    anchors: market.anchors,
    factors: market.factors,
  };
}

function play(seed, actions) {
  const state = createState(marketFor(seed), 'hint', true, 'procedural');
  let response = null;
  actions.forEach((action, idx) => {
    response = applyDecision(state, idx + 1, action, 1);
  });
  return { state, response };
}

const clamp01 = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));

test('四维评分严格按 40/25/20/15 公式计算', () => {
  const { response } = play(1234, ['BUY', 'HOLD', 'HOLD', 'SELL', 'HOLD', 'BUY', 'HOLD', 'HOLD', 'HOLD', 'HOLD']);
  const payload = response.review;
  const s = payload.summary;
  const bars = new Map(payload.bars.map((b) => [b.i, b]));
  const alpha = s.alphaPct / 100;
  const mdd = s.maxDrawdownPct / 100;
  const r = clamp01(0.5 + alpha / 0.3);
  const d = clamp01(1 - mdd / 0.3);
  const timing = [];
  for (const dec of payload.decisions) {
    if (dec.action === 'HOLD' || dec.shares <= 0) continue;
    const future = bars.get(Math.min(dec.barIndex + 10, s.settleIndex)).c;
    timing.push(dec.action === 'BUY' ? future / dec.dealPrice - 1 : dec.dealPrice / future - 1);
  }
  const tRaw = timing.reduce((a, b) => a + b, 0) / timing.length;
  const t = clamp01(0.5 + tRaw / 0.2);
  const p = s.score.dims.discipline.value / 100;
  assert.ok(Math.abs(s.score.dims.return.value - r * 100) < 0.2);
  assert.ok(Math.abs(s.score.dims.drawdown.value - d * 100) < 0.2);
  assert.ok(Math.abs(s.score.dims.timing.value - t * 100) < 0.2);
  assert.equal(s.score.raw, Math.round(100 * (0.4 * r + 0.25 * d + 0.2 * t + 0.15 * p)));
  assert.ok(s.score.total <= s.score.raw);
});

test('10 节点逐笔评级符合买卖/观望规则', () => {
  const { response } = play(4321, ['HOLD', 'BUY', 'HOLD', 'SELL', 'HOLD', 'HOLD', 'BUY', 'HOLD', 'SELL', 'HOLD']);
  const nodes = response.review.summary.nodes;
  assert.equal(nodes.length, NODE_COUNT);
  for (const node of nodes) {
    const chg = node.chg10Pct / 100;
    let expected;
    if (node.action === 'BUY') expected = chg >= 0.05 ? '优' : chg >= 0 ? '良' : chg >= -0.05 ? '差' : '劣';
    else if (node.action === 'SELL') expected = chg <= -0.05 ? '优' : chg <= 0 ? '良' : chg <= 0.05 ? '差' : '劣';
    else if (node.action === 'HOLD') expected = chg >= 0.03 ? '优' : chg <= -0.05 ? '劣' : '良';
    else expected = '—';
    assert.equal(node.grade, expected);
    assert.ok(node.comment.length > 0);
    assert.ok(node.snapshot.close > 0);
  }
});

test('零成交封顶：总分不超过 75 或 55，且 grade 不高于 A', () => {
  const { response } = play(2025, new Array(10).fill('HOLD'));
  const s = response.review.summary;
  assert.equal(s.tradeCount, 0);
  const cap = Math.max(...s.score.caps.map((c) => c.cap));
  assert.ok(s.score.total <= cap);
  assert.ok(['A', 'B', 'C', 'D'].includes(s.score.grade));
});

test('环境感知与反事实对照只使用当时可见读数', () => {
  const { response } = play(77, ['BUY'].concat(new Array(9).fill('HOLD')));
  const s = response.review.summary;
  assert.ok(s.envSense.score >= 0 && s.envSense.score <= 100);
  assert.equal(s.envSense.rows.length, 10);
  for (const row of s.envSense.rows) {
    const expected = row.action === 'BUY' ? row.tailwind : row.action === 'SELL' ? -row.tailwind : -0.5 * row.tailwind;
    assert.ok(Math.abs(row.alignment - expected) < 1e-3);
  }
  assert.equal(s.counterfactual.alwaysCashPct, 0);
  for (const item of s.counterfactual.envPolicyPlan) {
    assert.equal(item.action, item.tailwind >= 0.15 ? '持有' : '空仓');
  }
});

test('提前结算：基准窗口绑定结算节点，复盘揭晓后续走势', () => {
  const state = createState(marketFor(909), 'hint', true, 'procedural');
  applyDecision(state, 1, 'BUY', 1);
  applyDecision(state, 2, 'HOLD', 1);
  const current = state.nodeIndex;
  const response = settleEarly(state, current);
  const s = response.review.summary;
  const nodeBar = state.nodes[current - 1];
  assert.equal(s.endedEarly, true);
  assert.equal(s.endNode, current);
  assert.equal(s.benchmark.settlePrice, state.bars[nodeBar].c);
  assert.ok(response.review.bars[response.review.bars.length - 1].i > nodeBar);
  assert.equal(s.equityCurve[s.equityCurve.length - 1].i, nodeBar);
});

test('评分恒满足 0~100 且最终资产四舍五入到分', () => {
  const { response } = play(11, new Array(10).fill('HOLD'));
  const s = response.review.summary;
  assert.ok(s.score.total >= 0 && s.score.total <= 100);
  assert.equal(Number(s.finalEquity.toFixed(2)), s.finalEquity);
  assert.equal(Number((INITIAL_CASH_CENTS / 100 + s.netPnl).toFixed(2)), Number(s.finalEquity.toFixed(2)));
});
