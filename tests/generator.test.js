import test from 'node:test';
import assert from 'node:assert/strict';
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
} from '../src/config.js';
import { assertIndicatorsFinite, computeIndicators } from '../src/indicators.js';
import { SCRIPTS, buildNodes, generateMarket } from '../src/market/generator.js';
import { envState, segmentAttribution } from '../src/market/environment.js';
import { liveSignals } from '../src/market/signals.js';
import { createState, inPlayDto, LeakError, assertNoLeak } from '../src/tech/engine.js';

function checkSeries(market) {
  const bars = market.bars;
  const total = bars.length;
  const visible = total - WARMUP_BARS;
  assert.ok(visible >= VISIBLE_MIN && visible <= VISIBLE_MAX, `可见长度 ${visible}`);
  let prev = null;
  for (const bar of bars) {
    assert.ok(bar.h >= Math.max(bar.o, bar.c));
    assert.ok(Math.min(bar.o, bar.c) >= bar.l);
    assert.ok(bar.l >= 0.01);
    assert.ok(bar.v > 0);
    if (prev !== null) {
      const limitUp = Math.floor(prev * 1.1 * 100 + 0.5) / 100;
      const limitDown = Math.max(0.01, Math.floor(prev * 0.9 * 100 + 0.5) / 100);
      assert.ok(bar.c <= limitUp + 1e-9 && bar.c >= limitDown - 1e-9, '收盘价必须被涨跌停截断');
      assert.ok(bar.o <= limitUp + 1e-9 && bar.o >= limitDown - 1e-9);
    }
    prev = bar.c;
  }
  const indicators = computeIndicators(bars);
  assertIndicatorsFinite(indicators, WARMUP_BARS);
  assert.ok(bars[FIRST_NODE_INDEX].c >= PRICE_MIN && bars[FIRST_NODE_INDEX].c <= PRICE_MAX);
  assert.equal(market.nodes[0], FIRST_NODE_INDEX);
  assert.equal(market.nodes.length, NODE_COUNT);
  for (let k = 1; k < market.nodes.length; k += 1) {
    const seg = market.nodes[k] - market.nodes[k - 1];
    assert.ok(seg >= SEG_MIN && seg <= SEG_MAX, `第 ${k + 1} 节点段长 ${seg}`);
  }
  const tail = total - 1 - market.nodes[market.nodes.length - 1];
  assert.ok(tail >= FINAL_MIN && tail <= FINAL_MAX, `尾段 ${tail}`);
}

test('六大剧本全部满足结构不变量与指标有限性', () => {
  for (const sid of Object.keys(SCRIPTS)) {
    for (let seed = 0; seed < 3; seed += 1) {
      checkSeries(generateMarket(1000 + seed * 31, sid));
    }
  }
});

test('50 局随机行情覆盖全部剧本，且最近两局剧本被排除', () => {
  const seen = new Set();
  for (let seed = 0; seed < 50; seed += 1) {
    const market = generateMarket(5000 + seed);
    seen.add(market.scriptId);
    checkSeries(market);
  }
  assert.deepEqual([...seen].sort(), Object.keys(SCRIPTS).sort());
  const excluded = generateMarket(77, null, ['T1', 'T2']);
  assert.ok(!['T1', 'T2'].includes(excluded.scriptId));
});

test('节点切分是因果的：同一序列重复计算得到相同节点', () => {
  const market = generateMarket(4242);
  const indicators = computeIndicators(market.bars);
  const again = buildNodes(market.bars, indicators, market.bars.length - 1);
  assert.deepEqual(again, market.nodes);
});

test('环境读数与区间归因保持恒等分解', () => {
  const market = generateMarket(909);
  const indicators = computeIndicators(market.bars);
  const env = envState(market.bars, indicators, FIRST_NODE_INDEX, market.factors);
  assert.equal(env.source, 'factor');
  assert.ok(env.tailwind >= -1 && env.tailwind <= 1);
  assert.ok(['tailwind', 'headwind', 'sideways', 'storm'].includes(env.weather.code));

  const attr = segmentAttribution(market.bars, market.factors, market.nodes[0], market.nodes[1]);
  assert.equal(attr.available, true);
  const totalLog = Math.log(1 + attr.totalPct / 100);
  const parts =
    Math.log(1 + attr.marketPct / 100) +
    Math.log(1 + attr.sectorPct / 100) +
    Math.log(1 + attr.idiosyncraticPct / 100);
  assert.ok(Math.abs(totalLog - parts) < 1e-3);
});

test('技术提示条为 1~2 条且带理论 ID', () => {
  const market = generateMarket(2024);
  const indicators = computeIndicators(market.bars);
  for (const cursor of [FIRST_NODE_INDEX, market.nodes[4], market.nodes[market.nodes.length - 1]]) {
    const signals = liveSignals(market.bars, indicators, cursor, { supports: [], resistances: [] });
    assert.ok(signals.length >= 1 && signals.length <= 2);
    for (const sig of signals) {
      assert.ok(sig.text && sig.theoryId);
      assert.ok(['bull', 'bear', 'neutral'].includes(sig.level));
    }
  }
});

test('盘中 DTO 不含未来 K 线、剧本名与阶段标注', () => {
  const market = generateMarket(3131);
  const source = {
    bars: market.bars,
    nodes: market.nodes,
    alias: market.alias,
    reveal: { kind: 'script', scriptId: market.scriptId, scriptName: market.scriptName, branchLabel: market.branchLabel },
    stages: market.stages,
    anchors: market.anchors,
    factors: market.factors,
  };
  const state = createState(source, 'hint', true, 'procedural');
  state.gameId = 'g';
  const dto = inPlayDto(state);
  const text = JSON.stringify(dto);
  for (const word of ['剧本', '威科夫', '分叉', market.scriptName]) assert.ok(!text.includes(word), word);
  assert.ok(dto.bars.every((b) => b.i <= dto.cursor));
  assert.ok(dto.indicators.ma5.length <= dto.cursor - 60 + 1);

  assert.throws(() => assertNoLeak({ bars: [{ i: 900 }] }, 109), LeakError);
  assert.throws(() => assertNoLeak({ stages: [] }, 109), LeakError);
  assert.throws(() => assertNoLeak({ liveSignals: [{ text: '本局剧本是主升浪' }] }, 109), LeakError);
  assert.throws(() => assertNoLeak({ indicators: { ma5: new Array(80).fill(1) } }, 109), LeakError);
});
