import test from 'node:test';
import assert from 'node:assert/strict';
import { NODE_COUNT, WARMUP_BARS } from '../src/config.js';
import {
  computeIndicators,
  weeklyBars,
  weeklyIndicators,
  adxWilder,
  onBalanceVolume,
  volumeRatio,
} from '../src/indicators.js';
import { buildAnalysis } from '../src/analysis.js';
import { generateMarket, SCRIPTS } from '../src/market/generator.js';
import { applyDecision, createState, inPlayDto } from '../src/tech/engine.js';

function sourceOf(market, overrides = {}) {
  return {
    bars: market.bars,
    nodes: market.nodes,
    alias: market.alias,
    reveal: {
      kind: 'script',
      scriptId: market.scriptId,
      scriptName: market.scriptName,
      branchLabel: market.branchLabel,
      summary: market.scriptSummary,
    },
    stages: market.stages,
    anchors: market.anchors,
    factors: market.factors,
    fundamentals: market.fundamentals,
    newsTimeline: market.newsTimeline,
    gapEvents: market.gapEvents,
    limitEvents: market.limitEvents,
    ...overrides,
  };
}

test('ADX(14) 与周线 MA 从索引 60 起零 NaN，且 audits 数值范围合理', () => {
  for (const sid of Object.keys(SCRIPTS)) {
    const market = generateMarket(20260101, sid);
    const indicators = computeIndicators(market.bars);
    for (let i = WARMUP_BARS; i < market.bars.length; i += 1) {
      for (const key of ['adx14', 'plusDI14', 'minusDI14', 'obv', 'weeklyMa5', 'weeklyMa10']) {
        assert.ok(Number.isFinite(indicators[key][i]), `${sid} ${key}[${i}] 必须有限`);
      }
      assert.ok(indicators.adx14[i] >= 0 && indicators.adx14[i] <= 100);
      assert.ok(indicators.plusDI14[i] >= 0 && indicators.minusDI14[i] >= 0);
      assert.ok(indicators.weeklyMa5[i] > 0 && indicators.weeklyMa10[i] > 0);
    }
  }
});

test('周线聚合每 5 根合成一根，OHLC 与成交量关系正确', () => {
  const market = generateMarket(31415, 'T1');
  const bars = market.bars.slice(0, 27);
  const weeks = weeklyBars(bars);
  assert.equal(weeks.length, Math.ceil(bars.length / 5));
  for (const week of weeks) {
    const span = bars.slice(week.startIndex, week.endIndex + 1);
    assert.equal(week.bars, span.length);
    assert.equal(week.o, span[0].o);
    assert.equal(week.c, span[span.length - 1].c);
    assert.equal(week.h, Math.max(...span.map((b) => b.h)));
    assert.equal(week.l, Math.min(...span.map((b) => b.l)));
    assert.equal(week.v, span.reduce((a, b) => a + b.v, 0));
  }
  const weekly = weeklyIndicators(market.bars, WARMUP_BARS);
  assert.ok(weekly.weeks >= 12);
  assert.ok(weekly.ma5 > 0 && weekly.ma10 > 0);
  assert.ok(['up', 'down', 'range'].includes(weekly.trend));
  const adx = adxWilder(market.bars, 14);
  const obv = onBalanceVolume(market.bars);
  assert.equal(adx.adx.length, market.bars.length);
  assert.equal(obv.length, market.bars.length);
});

test('analysis 是纯因果的：未来数据不会改变 cursor 时的结论', () => {
  const market = generateMarket(24680, 'T4');
  const cursor = market.nodes[4];
  const indicators = computeIndicators(market.bars);
  const base = buildAnalysis({
    bars: market.bars,
    indicators,
    cursor,
    factors: market.factors,
    fundamentals: market.fundamentals,
  });

  const truncatedBars = market.bars.slice(0, cursor + 1);
  const truncatedAnalysis = buildAnalysis({
    bars: truncatedBars,
    indicators: computeIndicators(truncatedBars),
    cursor,
    factors: market.factors,
    fundamentals: market.fundamentals,
  });
  assert.deepEqual(truncatedAnalysis, base);

  const mutated = market.bars.map((bar, i) =>
    i > cursor ? { ...bar, o: bar.o * 2.2, h: bar.h * 2.2, l: bar.l * 2.2, c: bar.c * 2.2, v: bar.v * 3 } : bar
  );
  const mutatedAnalysis = buildAnalysis({
    bars: mutated,
    indicators: computeIndicators(mutated),
    cursor,
    factors: market.factors,
    fundamentals: market.fundamentals,
  });
  assert.deepEqual(mutatedAnalysis, base);
  assert.equal(base.asOf.barIndex, cursor);
  assert.equal(base.disclaimer, '仅为历史状态描述，不构成预测或建议');
});

test('analysis DTO 覆盖趋势/动量/波动/量能/相对强弱/形态/支撑阻力/证据', () => {
  const market = generateMarket(13579, 'T2');
  const cursor = market.nodes[3];
  const indicators = computeIndicators(market.bars);
  const analysis = buildAnalysis({ bars: market.bars, indicators, cursor, factors: market.factors, fundamentals: market.fundamentals });

  assert.ok(['up', 'down', 'range'].includes(analysis.trend.daily.code));
  assert.ok(['up', 'down', 'range'].includes(analysis.trend.weekly.code));
  assert.ok(['trending', 'developing', 'weak', 'unknown'].includes(analysis.trend.adx.strength));
  assert.ok(['bull', 'bear', 'mixed'].includes(analysis.trend.daily.alignment));
  assert.ok(['golden_cross', 'death_cross', 'none'].includes(analysis.momentum.macd.cross));
  assert.ok(['above_zero', 'below_zero'].includes(analysis.momentum.macd.zone));
  assert.ok(analysis.momentum.rsi.rsi6 > 0 && analysis.momentum.rsi.rsi6 < 100);
  assert.ok(analysis.volatility.atrPct > 0);
  assert.ok(analysis.volatility.atrPercentile20 >= 0 && analysis.volatility.atrPercentile20 <= 1);
  assert.ok(analysis.volume.ratio > 0);
  assert.ok(analysis.relativeStrength && analysis.relativeStrength.window === 20);
  assert.ok(['hammer', 'shooting_star', 'doji', 'bullish_engulfing', 'bearish_engulfing', 'normal'].includes(analysis.pattern.code));
  assert.ok(analysis.levels.supportDistancePct === null || analysis.levels.supportDistancePct >= 0);
  assert.ok(analysis.levels.resistanceDistancePct === null || analysis.levels.resistanceDistancePct >= 0);
  assert.ok(analysis.evidence.length >= 3 && analysis.evidence.length <= 5);

  const withoutFactors = buildAnalysis({ bars: market.bars, indicators, cursor, factors: null, fundamentals: null });
  assert.equal(withoutFactors.relativeStrength, null);
  assert.equal(withoutFactors.fundamentals.available, false);
});

test('盘中 DTO 暴露 analysis 与模拟基本面，但不暴露消息/跳空/涨跌停标注', () => {
  const market = generateMarket(8888, 'T1');
  const state = createState(sourceOf(market), 'hint', true, 'procedural');
  state.gameId = 'analysis-play';
  const dto = inPlayDto(state);
  assert.ok(dto.analysis && dto.analysis.asOf.barIndex === dto.cursor);
  assert.equal(dto.fundamentals.disclosure, 'fictional');
  assert.equal(dto.fundamentals.label, '模拟基本面');
  assert.equal(dto.newsTimeline, undefined);
  assert.equal(dto.gapEvents, undefined);
  assert.equal(dto.limitEvents, undefined);
  assert.equal(dto.analysis.relativeStrength.available, undefined);
  assert.ok(dto.analysis.relativeStrength.window === 20);

  const resp = applyDecision(state, 1, 'HOLD', 1);
  assert.ok(resp.analysis && resp.analysis.asOf.barIndex === resp.cursor);
  assert.equal(resp.fundamentals.disclosure, 'fictional');
});

test('模拟基本面标记 fictional，且剧情气质只作描述（T1 改善 / T5 走弱）', () => {
  for (const sid of Object.keys(SCRIPTS)) {
    const market = generateMarket(4242, sid);
    const f = market.fundamentals;
    assert.equal(f.disclosure, 'fictional');
    assert.equal(f.label, '模拟基本面');
    assert.equal(f.quarters.length, 4);
    assert.ok(f.industry && f.mainBusiness && f.moat && f.risk);
    for (const field of ['netMarginPct', 'roePct', 'pe', 'pb', 'debtRatioPct']) {
      assert.ok(Number.isFinite(f[field]), `${sid}.${field}`);
    }
    for (const quarter of f.quarters) {
      assert.ok(Number.isFinite(quarter.revenueYoYPct));
      assert.ok(Number.isFinite(quarter.netMarginPct));
    }
    assert.ok(f.caveat.includes('不代表'));
  }
  const t1 = generateMarket(4242, 'T1').fundamentals;
  assert.equal(t1.trendCode, 'improving');
  assert.ok(t1.quarters[0].revenueYoYPct > t1.quarters[3].revenueYoYPct);
  const t5 = generateMarket(4242, 'T5').fundamentals;
  assert.equal(t5.trendCode, 'weakening');
  assert.ok(t5.quarters[0].revenueYoYPct < t5.quarters[3].revenueYoYPct);
});

test('历史回放模式没有基本面：盘中为 null，复盘也不编造', () => {
  const market = generateMarket(5150, 'T3');
  const state = createState(
    sourceOf(market, { factors: null, fundamentals: undefined, newsTimeline: undefined, gapEvents: undefined, limitEvents: undefined }),
    'hint',
    false,
    'historical'
  );
  state.gameId = 'history-null';
  const dto = inPlayDto(state);
  assert.equal(dto.fundamentals, null);
  assert.equal(dto.analysis.relativeStrength, null);
  let last = null;
  for (let i = 1; i <= NODE_COUNT; i += 1) last = applyDecision(state, i, 'HOLD', 1);
  const review = last.review;
  assert.equal(review.fundamentals, null);
  assert.equal(review.summary.fundamentals, null);
  assert.equal(review.summary.fundamentalTech.available, false);
  assert.ok(review.summary.fundamentalTech.note.includes('不编造'));
});

test('复盘包含 analysis、基本面卡、基本面 vs 技术面对照与 3~6 条虚构消息', () => {
  const market = generateMarket(6161, 'T5');
  assert.ok(market.newsTimeline.length >= 3 && market.newsTimeline.length <= 6);
  for (let i = 1; i < market.newsTimeline.length; i += 1) {
    assert.ok(market.newsTimeline[i].barIndex >= market.newsTimeline[i - 1].barIndex);
  }
  for (const event of market.newsTimeline) {
    assert.ok(event.barIndex >= WARMUP_BARS && event.barIndex < market.bars.length);
    assert.ok(event.text.includes('虚构消息'));
  }

  const state = createState(sourceOf(market), 'hint', true, 'procedural');
  state.gameId = 'review-analysis';
  let last = null;
  for (let i = 1; i <= NODE_COUNT; i += 1) last = applyDecision(state, i, 'HOLD', 1);
  const review = last.review;
  assert.ok(review.analysis);
  assert.equal(review.analysis.asOf.barIndex, review.summary.settleIndex);
  assert.equal(review.fundamentals.disclosure, 'fictional');
  assert.equal(review.summary.fundamentals.disclosure, 'fictional');
  assert.equal(review.summary.fundamentalTech.available, true);
  assert.ok(review.summary.fundamentalTech.headline.length > 0);
  assert.equal(review.newsTimeline.length, market.newsTimeline.length);
  assert.equal(review.summary.newsTimeline.length, market.newsTimeline.length);
  assert.ok(review.summary.nodes.every((node) => node.analysis && node.analysis.asOf.barIndex === node.barIndex));
  assert.equal(review.gapEvents.length, market.gapEvents.length);
  assert.equal(review.limitEvents.length, market.limitEvents.length);
});

test('行情拟真：缩量回踩真的缩量、放量突破真的放量、涨跌停影线收在极限价', () => {
  for (const sid of Object.keys(SCRIPTS)) {
    const market = generateMarket(2468, sid);
    const indicators = computeIndicators(market.bars);
    for (const stage of market.stages) {
      if (stage.hidden) continue;
      for (let i = Math.max(1, stage.from); i <= stage.to; i += 1) {
        const ratio = volumeRatio(market.bars, indicators, i);
        if (stage.theoryId === 'ma_pullback') {
          assert.ok(ratio <= 0.95, `${sid} ${stage.stageId} 回踩量比 ${ratio} 未缩量 @${i}`);
        }
      }
      if (stage.theoryId !== 'ma_pullback' && /breakout|sos|neck|breakout_bull|upbreak/.test(stage.stageId)) {
        for (let i = Math.max(1, stage.from); i <= stage.to; i += 1) {
          assert.ok(volumeRatio(market.bars, indicators, i) >= 1.5, `${sid} ${stage.stageId} 突破量比不足 @${i}`);
        }
      }
    }
    for (let i = 1; i < market.bars.length; i += 1) {
      const prev = market.bars[i - 1].c;
      const limitUp = Math.floor(prev * 1.1 * 100 + 0.5) / 100;
      const limitDown = Math.max(0.01, Math.floor(prev * 0.9 * 100 + 0.5) / 100);
      const bar = market.bars[i];
      if (bar.c >= limitUp - 1e-9) assert.equal(bar.h, limitUp);
      if (bar.c <= limitDown + 1e-9) assert.equal(bar.l, limitDown);
      assert.ok(bar.h >= Math.max(bar.o, bar.c));
      assert.ok(Math.min(bar.o, bar.c) >= bar.l);
      assert.ok(bar.l > 0 && bar.v > 0);
    }
  }
});
