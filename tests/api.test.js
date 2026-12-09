import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgl-node-test-'));
process.env.PGL_DATA_DIR = dataDir;

const { createServer } = await import('../src/app.js');
const { CASE_PACK, PACK_PROBLEMS } = await import('../src/event/cases.js');

const server = createServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let playerCounter = 0;

function player() {
  playerCounter += 1;
  return `testplayer${String(playerCounter).padStart(4, '0')}`;
}

async function call(playerId, method, url, body) {
  const headers = { 'X-Player-Id': playerId };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const resp = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await resp.json();
  return { status: resp.status, body: json };
}

test.after(() => server.close());

async function playTech(playerId, actions, prefix = 'k') {
  const created = await call(playerId, 'POST', '/api/games', { mode: 'hint', feesEnabled: true, source: 'procedural' });
  assert.equal(created.status, 200);
  const gameId = created.body.gameId;
  let last = null;
  for (let i = 0; i < actions.length; i += 1) {
    const node = i + 1;
    last = await call(playerId, 'POST', `/api/games/${gameId}/decision`, {
      nodeIndex: node,
      action: actions[i],
      ratio: 1,
      idempotencyKey: `${prefix}-${node}`,
    });
    assert.equal(last.status, 200, JSON.stringify(last.body));
  }
  return { gameId, last: last.body, created: created.body };
}

test('开局响应只含 50 根可见 K 线，且不含剧本/阶段字段', async () => {
  const playerId = player();
  const { created } = await playTech(playerId, ['HOLD']);
  assert.equal(created.cursor, 109);
  assert.equal(created.bars.length, 50);
  assert.equal(created.bars[0].i, 60);
  const text = JSON.stringify(created);
  for (const key of ['stages', 'anchors', 'reveal', 'factors', '"review"']) assert.ok(!text.includes(key), key);
  assert.equal(created.rules.initialCash, 100000);
  assert.equal(created.env.weather.code.length > 0, true);
});

test('同一幂等键只扣款一次，错乱节点返回 409', async () => {
  const playerId = player();
  const created = await call(playerId, 'POST', '/api/games', { mode: 'hint', feesEnabled: true, source: 'procedural' });
  const gameId = created.body.gameId;
  const payload = { nodeIndex: 1, action: 'BUY', ratio: 1, idempotencyKey: 'dup' };
  const first = await call(playerId, 'POST', `/api/games/${gameId}/decision`, payload);
  const second = await call(playerId, 'POST', `/api/games/${gameId}/decision`, payload);
  assert.equal(first.status, 200);
  assert.deepEqual(second.body, first.body);

  const state = await call(playerId, 'GET', `/api/games/${gameId}`);
  assert.equal(state.body.decisions.length, 1);
  assert.equal(state.body.account.shares, first.body.trade.shares);

  const wrong = await call(playerId, 'POST', `/api/games/${gameId}/decision`, {
    nodeIndex: 4,
    action: 'HOLD',
    ratio: 1,
    idempotencyKey: 'wrong',
  });
  assert.equal(wrong.status, 409);
  assert.equal(wrong.body.error.code, 'NODE_MISMATCH');
});

test('非法动作被拒绝：空仓卖出、非法仓位', async () => {
  const playerId = player();
  const created = await call(playerId, 'POST', '/api/games', { mode: 'hint', feesEnabled: true, source: 'procedural' });
  const gameId = created.body.gameId;
  const sell = await call(playerId, 'POST', `/api/games/${gameId}/decision`, {
    nodeIndex: 1, action: 'SELL', ratio: 1, idempotencyKey: 's',
  });
  assert.equal(sell.status, 409);
  assert.equal(sell.body.error.code, 'SELL_REJECTED');
  const badRatio = await call(playerId, 'POST', `/api/games/${gameId}/decision`, {
    nodeIndex: 1, action: 'BUY', ratio: 0.4, idempotencyKey: 'r',
  });
  assert.equal(badRatio.status, 400);
  assert.equal(badRatio.body.error.code, 'INVALID_RATIO');
});

test('完整 10 节点对局产出四维评分、逐笔诊断与理论卡', async () => {
  const playerId = player();
  const { last } = await playTech(playerId, ['BUY', 'HOLD', 'HOLD', 'SELL', 'HOLD', 'BUY', 'HOLD', 'HOLD', 'HOLD', 'HOLD'], 'full');
  assert.equal(last.status, 'SETTLED');
  const review = last.review;
  assert.equal(review.status, 'REVIEW');
  assert.equal(review.summary.nodes.length, 10);
  assert.equal(review.summary.theories.length, review.summary.theoryIds.length);
  assert.ok(review.summary.score.total >= 0 && review.summary.score.total <= 100);
  assert.ok(['S', 'A', 'B', 'C', 'D'].includes(review.summary.score.grade));
  assert.equal(review.summary.envSense.rows.length, 10);
  assert.equal(review.summary.equityCurve[0].i, 109);
  assert.ok(review.summary.equityCurve.length > 100);
  assert.equal(review.summary.counterfactual.buyAndHoldPct, review.summary.benchmark.returnPct);
  assert.equal(review.summary.counterfactual.envPolicyPlan.length, 10);
});

test('零成交会触发封顶与「全程观望」标签', async () => {
  const playerId = player();
  const { last } = await playTech(playerId, new Array(10).fill('HOLD'), 'zero');
  const summary = last.review.summary;
  assert.equal(summary.tradeCount, 0);
  assert.ok(summary.score.caps.length >= 1);
  assert.ok(summary.score.total <= Math.max(...summary.score.caps.map((c) => c.cap)));
  assert.ok(summary.tags.some((t) => t.id === 'all_watch'));
});

test('提前结算按当前节点收盘价，且复盘揭晓后续走势', async () => {
  const playerId = player();
  const game = await call(playerId, 'POST', '/api/games', { mode: 'hint', feesEnabled: false, source: 'procedural' });
  const gameId = game.body.gameId;
  await call(playerId, 'POST', `/api/games/${gameId}/decision`, { nodeIndex: 1, action: 'BUY', ratio: 1, idempotencyKey: 'e1' });
  const current = (await call(playerId, 'GET', `/api/games/${gameId}`)).body;
  const nodeBar = current.nodes[current.nodes.length - 1].barIndex;
  const settlePrice = current.bars[current.bars.length - 1].c;
  const settled = await call(playerId, 'POST', `/api/games/${gameId}/settle`, { nodeIndex: current.nodeIndex });
  assert.equal(settled.status, 200);
  const summary = settled.body.review.summary;
  assert.equal(summary.endedEarly, true);
  assert.equal(summary.endNode, current.nodeIndex);
  assert.equal(summary.benchmark.settlePrice, settlePrice);
  assert.ok(settled.body.review.bars[settled.body.review.bars.length - 1].i > nodeBar);
  const again = await call(playerId, 'POST', `/api/games/${gameId}/settle`, { nodeIndex: 2 });
  assert.equal(again.status, 409);
});

test('刷新后恢复对局，active 接口返回当前节点', async () => {
  const playerId = player();
  const game = await call(playerId, 'POST', '/api/games', { mode: 'hint', feesEnabled: true, source: 'procedural' });
  const gameId = game.body.gameId;
  for (const n of [1, 2, 3]) {
    await call(playerId, 'POST', `/api/games/${gameId}/decision`, {
      nodeIndex: n, action: n === 1 ? 'BUY' : 'HOLD', ratio: 1, idempotencyKey: `r${n}`,
    });
  }
  const resumed = await call(playerId, 'GET', `/api/games/${gameId}`);
  assert.equal(resumed.body.nodeIndex, 4);
  assert.equal(resumed.body.decisions.length, 3);
  const active = await call(playerId, 'GET', '/api/games/active');
  assert.equal(active.body.active.gameId, gameId);
  assert.equal(active.body.active.nodeIndex, 4);
});

test('历史回放：对局中匿名，复盘才揭晓真实标的信息', async () => {
  const playerId = player();
  const health = await call(playerId, 'GET', '/api/health');
  assert.ok(health.body.historicalSeriesCount >= 3);
  const game = await call(playerId, 'POST', '/api/games', { mode: 'hint', feesEnabled: true, source: 'historical' });
  assert.equal(game.body.source, 'historical');
  assert.ok(game.body.stockAlias.startsWith('匿名标的'));
  assert.equal(game.body.env.market.available, false);
  const gameId = game.body.gameId;
  let last = null;
  for (let n = 1; n <= 10; n += 1) {
    last = await call(playerId, 'POST', `/api/games/${gameId}/decision`, {
      nodeIndex: n, action: 'HOLD', ratio: 1, idempotencyKey: `h${n}`,
    });
  }
  const reveal = last.body.review.reveal;
  assert.equal(reveal.kind, 'historical');
  assert.match(reveal.symbol, /^\d{6}$/);
  assert.ok(reveal.dateRange.includes('~'));
  assert.ok(last.body.review.stages.length > 0);
});

test('事件案例库完整，每局抽取 10 个不重复事件且类型多样', () => {
  assert.deepEqual(PACK_PROBLEMS, []);
  assert.ok(CASE_PACK.cases.length >= 40);
  const types = new Set(CASE_PACK.cases.map((c) => c.eventType));
  assert.ok(types.size >= 3);
});

test('事件开局拒绝不存在或重复的 caseIds，不能注入虚构案例', async () => {
  const playerId = player();
  const valid = CASE_PACK.cases.slice(0, 10).map((c) => c.caseId);
  const unknown = await call(playerId, 'POST', '/api/event-games', { caseIds: [...valid.slice(0, 9), 'NOT_A_REAL_CASE'] });
  assert.equal(unknown.status, 400);
  const duplicate = await call(playerId, 'POST', '/api/event-games', { caseIds: [...valid.slice(0, 9), valid[0]] });
  assert.equal(duplicate.status, 400);
  const ok = await call(playerId, 'POST', '/api/event-games', { caseIds: valid });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.case.caseId, valid[0]);
});

test('事件模式：买前不泄露未来，买入后按批揭示，整局按复利串联', async () => {
  const playerId = player();
  const created = await call(playerId, 'POST', '/api/event-games', {});
  assert.equal(created.body.phase, 'SELECTING');
  assert.equal(created.body.case.candidates.length, 3);
  assert.equal(created.body.case.verification, 'official_announcement_and_real_daily_bars');
  assert.equal(created.body.case.fictional, false);
  assert.match(created.body.case.news.pdfUrl, /^https:\/\/static\.cninfo\.com\.cn\//);
  const text = JSON.stringify(created.body);
  assert.ok(!text.includes('postBars') && !text.includes('settlePrice'));

  const gameId = created.body.gameId;
  const firstCandidates = created.body.case.candidates;
  const firstId = firstCandidates[0].id;
  const otherId = firstCandidates[2].id;
  const select = await call(playerId, 'POST', `/api/event-games/${gameId}/select`, { roundIndex: 1, candidateId: firstId });
  assert.equal(select.body.selectedCandidateId, firstId);
  const reselect = await call(playerId, 'POST', `/api/event-games/${gameId}/select`, { roundIndex: 1, candidateId: otherId });
  assert.equal(reselect.body.selectedCandidateId, otherId);

  const buy = await call(playerId, 'POST', `/api/event-games/${gameId}/buy`, {
    roundIndex: 1, candidateId: otherId, idempotencyKey: 'ev-buy',
  });
  assert.equal(buy.body.phase, 'HOLDING');
  const buyAgain = await call(playerId, 'POST', `/api/event-games/${gameId}/buy`, {
    roundIndex: 1, candidateId: firstId, idempotencyKey: 'ev-buy-2',
  });
  assert.equal(buyAgain.status, 409);

  const reveal = await call(playerId, 'POST', `/api/event-games/${gameId}/reveal`, { roundIndex: 1, upTo: 20 });
  assert.equal(reveal.body.holding.revealedUpTo, 6);
  const final = await call(playerId, 'POST', `/api/event-games/${gameId}/reveal`, { roundIndex: 1, upTo: 20, skip: true });
  assert.equal(final.body.phase, 'ROUND_REVIEW');
  assert.equal(final.body.roundReview.comparison.length, 3);
  assert.equal(final.body.roundReview.comparison.filter((c) => c.isBest).length >= 1, true);

  const collect = await call(playerId, 'POST', `/api/event-games/${gameId}/collect`, { roundIndex: 1 });
  assert.equal(collect.body.collectedCount, 1);
  const collectAgain = await call(playerId, 'POST', `/api/event-games/${gameId}/collect`, { roundIndex: 1 });
  assert.equal(collectAgain.body.collectedCount, 1);

  await call(playerId, 'POST', `/api/event-games/${gameId}/next`, {});
  for (let round = 2; round <= 10; round += 1) {
    const current = await call(playerId, 'GET', `/api/event-games/${gameId}`);
    assert.equal(current.body.roundIndex, round);
    const candidateId = current.body.case.candidates[0].id;
    await call(playerId, 'POST', `/api/event-games/${gameId}/buy`, {
      roundIndex: round, candidateId, idempotencyKey: `eb-${round}`,
    });
    await call(playerId, 'POST', `/api/event-games/${gameId}/reveal`, { roundIndex: round, upTo: 20, skip: true });
    await call(playerId, 'POST', `/api/event-games/${gameId}/next`, {});
  }
  const finished = await call(playerId, 'GET', `/api/event-games/${gameId}`);
  assert.equal(finished.body.phase, 'FINAL_REVIEW');
  const review = finished.body.finalReview;
  assert.equal(review.rounds.length, 10);
  assert.equal(review.collection.total, 10);
  let compounded = 1000000;
  for (const round of review.rounds) compounded *= 1 + round.returnPct / 100;
  assert.ok(Math.abs(compounded - review.finalEquity) < review.finalEquity * 0.005);
});

test('战绩、统计、理论词典与方法卡接口', async () => {
  const playerId = player();
  await playTech(playerId, ['BUY'].concat(new Array(9).fill('HOLD')), 'hist');
  const history = await call(playerId, 'GET', '/api/history');
  assert.ok(history.body.items.length >= 1);
  assert.ok(history.body.items[0].grade);
  const stats = await call(playerId, 'GET', '/api/stats');
  assert.ok(stats.body.tech.finished >= 1);
  const theories = await call(playerId, 'GET', '/api/theories');
  assert.equal(theories.body.theories.length, 8);
  assert.ok(theories.body.envCards.length >= 5);
  assert.ok(theories.body.principle.includes('外部环境是因'));
  const methods = await call(playerId, 'GET', '/api/event-methods');
  assert.ok(methods.body.cards.length >= 10);
  const cleared = await call(playerId, 'DELETE', '/api/history');
  assert.ok(cleared.body.deleted >= 1);
  const empty = await call(playerId, 'GET', '/api/history');
  assert.equal(empty.body.items.length, 0);
});

test('静态资源同源托管，前端不含外网 CDN 与原生弹窗', async () => {
  const resp = await fetch(base + '/');
  assert.equal(resp.status, 200);
  const html = await resp.text();
  assert.ok(html.includes('盘感实验室'));
  for (const bad of ['http://', 'https://', 'unpkg', 'jsdelivr', 'googleapis']) assert.ok(!html.includes(bad), bad);
  const app = await fetch(base + '/src/app.js');
  assert.equal(app.status, 200);
  const js = await app.text();
  assert.ok(!/\balert\s*\(/.test(js) && !/\bconfirm\s*\(/.test(js) && !/\bprompt\s*\(/.test(js));
});
