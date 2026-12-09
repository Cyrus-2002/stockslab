import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgl-robust-'));
process.env.PGL_DATA_DIR = dataDir;

const { createServer } = await import('../src/app.js');
const { CASE_PACK, LEGACY_CASE_PACK, caseForRound, casePublicDto } = await import('../src/event/cases.js');

const server = createServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => server.close());

async function post(url, body, playerId) {
  const resp = await fetch(base + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Id': playerId },
    body: JSON.stringify(body),
  });
  return { status: resp.status, body: await resp.json() };
}

test('畸形 Cookie 不会击穿进程', async () => {
  const resp = await fetch(`${base}/api/health`, { headers: { Cookie: 'pgl_pid=%E0%A4%A' } });
  assert.equal(resp.status, 200);
  const alive = await fetch(`${base}/api/health`);
  assert.equal(alive.status, 200);
});

test('null 请求体返回 400 而不是 500', async () => {
  const resp = await fetch(`${base}/api/games`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Id': 'robustplayer1' },
    body: 'null',
  });
  assert.equal(resp.status, 400);
  const body = await resp.json();
  assert.equal(body.error.code, 'INVALID_BODY');
});

test('原型属性名作为幂等键不会返回 500', async () => {
  const game = await post('/api/games', { mode: 'hint', feesEnabled: true, source: 'procedural' }, 'robustplayer2');
  assert.equal(game.status, 200);
  const gameId = game.body.gameId;
  const payload = { nodeIndex: 1, action: 'BUY', ratio: 1, idempotencyKey: 'constructor' };
  const first = await post(`/api/games/${gameId}/decision`, payload, 'robustplayer2');
  assert.equal(first.status, 200);
  assert.ok(first.body.trade.shares > 0);
  const second = await post(`/api/games/${gameId}/decision`, payload, 'robustplayer2');
  assert.equal(second.status, 200);
  assert.deepEqual(second.body, first.body);
});

test('非整数 nodeIndex 被拒绝', async () => {
  const game = await post('/api/games', { mode: 'hint', feesEnabled: true, source: 'procedural' }, 'robustplayer3');
  const resp = await post(
    `/api/games/${game.body.gameId}/decision`,
    { nodeIndex: 1.5, action: 'BUY', ratio: 1, idempotencyKey: 'node-frac' },
    'robustplayer3'
  );
  assert.equal(resp.status, 400);
  assert.equal(resp.body.error.code, 'INVALID_NODE_INDEX');
});

test('事件揭示缺少 upTo 时回退为下一批，不产生 NaN', async () => {
  const game = await post('/api/event-games', {}, 'robustplayer4');
  const gameId = game.body.gameId;
  const candidateId = game.body.case.candidates[0].id;
  const buy = await post(
    `/api/event-games/${gameId}/buy`,
    { roundIndex: 1, candidateId, idempotencyKey: 'robust-buy' },
    'robustplayer4'
  );
  assert.equal(buy.status, 200);
  const revealed = await post(
    `/api/event-games/${gameId}/reveal`,
    { roundIndex: 1, upTo: 'x' },
    'robustplayer4'
  );
  assert.equal(revealed.status, 200);
  assert.equal(revealed.body.holding.revealedUpTo, 6);
  assert.equal(revealed.body.holding.dayLabel, 'T+6 / 20');
});

test('真实公告案例只披露公告前 30 根，买入价来自 T+1 开盘且不泄露结果', () => {
  const item = CASE_PACK.cases[0];
  const dto = casePublicDto(item);
  assert.equal(dto.fictional, false);
  assert.match(dto.news.pdfUrl, /^https:\/\/static\.cninfo\.com\.cn\//);
  for (const cand of dto.candidates) {
    assert.equal(cand.preBars.length, 30);
    assert.ok(cand.preBars.every((bar) => !bar.d.startsWith('T+')));
    assert.ok(!Object.hasOwn(cand, 'postBars'));
    assert.ok(!Object.hasOwn(cand, 'settlePrice'));
  }
  const cand = item.candidates[0];
  assert.equal(cand.series.buyPrice, cand.series.postBars[0].o);
  assert.equal(cand.series.postBars.length, 20);
  assert.equal(cand.series.postBars[0].d, 'T+1');
});

test('旧事件对局没有 caseIds 时仍读取原案例，新对局按保存的 caseIds 读取', () => {
  assert.equal(caseForRound(1).caseId, LEGACY_CASE_PACK.cases[0].caseId);
  assert.equal(caseForRound(1, { caseIds: [CASE_PACK.cases[7].caseId] }).caseId, CASE_PACK.cases[7].caseId);
  assert.notEqual(caseForRound(1, { caseIds: [CASE_PACK.cases[7].caseId] }).news.announcementId, LEGACY_CASE_PACK.cases[0].news.announcementId);
});

test('路径穿越被拒绝', async () => {
  const resp = await fetch(`${base}/..%2fpublic-secret/x`);
  assert.equal(resp.status, 403);
});

test('健康检查报告存储持久性', async () => {
  const resp = await fetch(`${base}/api/health`);
  const body = await resp.json();
  assert.equal(body.status, 'ok');
  assert.equal(typeof body.dbPersistent, 'boolean');
  assert.equal(body.casePackReady, true);
});
