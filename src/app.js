// HTTP 服务：同源静态托管 + REST API + 物理防剧透错误处理
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  COOKIE_MAX_AGE,
  COOKIE_NAME,
  COOKIE_SECURE,
  DISCLAIMER,
  EVENT_CASE_PACK_VERSION,
  EVENT_ROUNDS,
  HISTORY_LIMIT,
  NODE_COUNT,
  PUBLIC_DIR,
  WARMUP_BARS,
} from './config.js';
import { computeIndicators } from './indicators.js';
import { buildNodes, generateMarket } from './market/generator.js';
import { anonymize, autoAnchors, autoStages } from './market/historical.js';
import { allEnvCards, allTheories } from './market/theories.js';
import { CASE_PACK, PACK_PROBLEMS, validatePack } from './event/cases.js';
import * as eventEngine from './event/engine.js';
import * as techEngine from './tech/engine.js';
import {
  activeGame,
  createGame,
  deleteGame,
  deleteGames,
  getIdempotent,
  getGame,
  initStore,
  listSeries,
  playerGames,
  recentScriptIds,
  saveAll,
  setIdempotent,
  storeInfo,
  updateGame,
  usableSeries,
} from './store.js';
import { createRng } from './rng.js';

const PLAYER_RE = /^[A-Za-z0-9_-]{8,64}$/;
const IDEMPOTENCY_RE = /^[A-Za-z0-9_-]{1,96}$/;

function requireIdempotencyKey(value) {
  const key = String(value || '');
  if (!IDEMPOTENCY_RE.test(key)) {
    throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'idempotencyKey 只能包含字母、数字、下划线和短横线，长度 1~96');
  }
  return key;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'SAMEORIGIN',
};

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, status, code, message, extraHeaders = {}) {
  sendJson(res, status, { error: { code, message } }, extraHeaders);
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return '';
  }
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out[key] = safeDecode(value);
  }
  return out;
}

function resolvePlayer(req) {
  const cookies = parseCookies(req.headers.cookie);
  let playerId = cookies[COOKIE_NAME];
  if (!PLAYER_RE.test(playerId || '')) {
    const header = String(req.headers['x-player-id'] || '');
    playerId = PLAYER_RE.test(header) ? header : randomUUID().replace(/-/g, '');
  }
  const cookie = `${COOKIE_NAME}=${encodeURIComponent(playerId)}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; SameSite=Lax${
    COOKIE_SECURE ? '; Secure' : ''
  }`;
  return { playerId, cookie };
}

function readJson(req, limit = 1_048_576) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求体过大'));
        return;
      }
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new HttpError(400, 'INVALID_BODY', '请求体必须是 JSON 对象'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'INVALID_JSON', '请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

const randomSeed = () => Math.floor(Math.random() * 2 ** 31);
const now = () => new Date().toISOString();
const STARTED_AT = now();

function buildHistoricalMarket() {
  const rows = usableSeries();
  if (!rows.length) {
    throw new HttpError(409, 'NO_HISTORICAL_DATA', '尚未导入可用的真实历史日 K，请先运行 import-csv 或选择其它行情来源');
  }
  const series = rows[Math.floor(Math.random() * rows.length)];
  const rng = createRng(randomSeed());
  const anon = anonymize(series.bars, rng, {
    symbol: series.symbol,
    name: series.name,
    market: series.market,
    note: series.note,
  });
  const bars = anon.bars;
  const indicators = computeIndicators(bars);
  return {
    bars,
    nodes: buildNodes(bars, indicators, bars.length - 1),
    alias: anon.alias,
    reveal: anon.reveal,
    stages: autoStages(bars, indicators),
    anchors: autoAnchors(bars, indicators),
    factors: null,
  };
}

function techSummary(review) {
  return {
    totalReturnPct: review.totalReturnPct,
    alphaPct: review.alphaPct,
    score: review.score ? review.score.total : null,
    grade: review.score ? review.score.grade : null,
    tags: (review.tags || []).map((t) => t.label),
  };
}

function eventSummary(state) {
  return {
    equity: Number(Number(state.equity).toFixed(2)),
    phase: state.phase,
    collectedCount: state.collected.length,
  };
}

function handleTechCreate(body, playerId) {
  const mode = body.mode === 'blind' ? 'blind' : 'hint';
  const feesEnabled = body.feesEnabled !== false;
  const sourceInput = ['auto', 'procedural', 'historical'].includes(body.source) ? body.source : 'auto';
  const available = usableSeries().length;
  let source = 'procedural';
  let market;
  if (sourceInput === 'historical' || (sourceInput === 'auto' && available > 0 && Math.random() < 0.3)) {
    market = buildHistoricalMarket();
    source = 'historical';
  } else {
    const generated = generateMarket(randomSeed(), null, recentScriptIds(playerId));
    market = {
      bars: generated.bars,
      nodes: generated.nodes,
      alias: generated.alias,
      reveal: {
        kind: 'script',
        scriptId: generated.scriptId,
        scriptName: generated.scriptName,
        branchLabel: generated.branchLabel,
        summary: generated.scriptSummary,
      },
      stages: generated.stages,
      anchors: generated.anchors,
      factors: generated.factors,
      fundamentals: generated.fundamentals,
      newsTimeline: generated.newsTimeline,
      gapEvents: generated.gapEvents,
      limitEvents: generated.limitEvents,
    };
  }
  const id = randomUUID().replace(/-/g, '');
  const state = techEngine.createState(market, mode, feesEnabled, source);
  state.gameId = id;
  const record = {
    id,
    playerId,
    kind: 'tech',
    status: 'DECIDING',
    createdAt: now(),
    updatedAt: now(),
    endedAt: null,
    summary: null,
    state,
  };
  createGame(record);
  return techEngine.inPlayDto(state);
}

function handleTechDecision(body, playerId, gameId) {
  const record = getGame(gameId);
  if (!record || record.playerId !== playerId || record.kind !== 'tech') {
    throw new HttpError(404, 'GAME_NOT_FOUND', '对局不存在或不属于当前玩家');
  }
  const key = requireIdempotencyKey(body.idempotencyKey);
  const cached = getIdempotent(gameId, key);
  if (cached) return cached.response;

  const working = structuredClone(record.state);
  const nodeIndex = Number(body.nodeIndex);
  if (!Number.isInteger(nodeIndex) || nodeIndex < 1 || nodeIndex > NODE_COUNT) {
    throw new HttpError(400, 'INVALID_NODE_INDEX', 'nodeIndex 必须是 1~10 的整数');
  }
  const action = String(body.action || '');
  const ratio = body.ratio === undefined ? 1 : Number(body.ratio);
  let response;
  try {
    response = techEngine.applyDecision(working, nodeIndex, action, ratio);
  } catch (err) {
    if (err instanceof techEngine.DecisionError) throw new HttpError(err.status, err.code, err.message);
    throw err;
  }
  record.state = working;
  record.updatedAt = now();
  if (working.status === 'SETTLED' && response.review) {
    record.status = 'REVIEW';
    record.endedAt = now();
    record.summary = techSummary(response.review.summary);
  }
  updateGame(record, { persistNow: false });
  setIdempotent(gameId, key, 'decision', response, { persistNow: false });
  saveAll();
  return response;
}

function handleTechSettle(body, playerId, gameId) {
  const record = getGame(gameId);
  if (!record || record.playerId !== playerId || record.kind !== 'tech') {
    throw new HttpError(404, 'GAME_NOT_FOUND', '对局不存在或不属于当前玩家');
  }
  const working = structuredClone(record.state);
  let response;
  try {
    response = techEngine.settleEarly(working, Number(body.nodeIndex));
  } catch (err) {
    if (err instanceof techEngine.DecisionError) throw new HttpError(err.status, err.code, err.message);
    throw err;
  }
  record.state = working;
  record.status = 'REVIEW';
  record.endedAt = now();
  record.updatedAt = now();
  record.summary = techSummary(response.review.summary);
  updateGame(record);
  return response;
}

function loadEventRecord(playerId, gameId) {
  const record = getGame(gameId);
  if (!record || record.playerId !== playerId || record.kind !== 'event') {
    throw new HttpError(404, 'GAME_NOT_FOUND', '训练局不存在或不属于当前玩家');
  }
  return record;
}

function eventError(err) {
  if (err instanceof eventEngine.EventError) return new HttpError(err.status, err.code, err.message);
  return err;
}

function handleEventBuy(body, playerId, gameId) {
  const record = loadEventRecord(playerId, gameId);
  const key = requireIdempotencyKey(body.idempotencyKey);
  const cached = getIdempotent(gameId, key);
  if (cached) return cached.response;

  const working = structuredClone(record.state);
  let dto;
  try {
    dto = eventEngine.buy(working, Number(body.roundIndex), String(body.candidateId || ''));
  } catch (err) {
    throw eventError(err);
  }
  record.state = working;
  record.status = 'REVEALING';
  record.updatedAt = now();
  record.summary = eventSummary(working);
  updateGame(record, { persistNow: false });
  setIdempotent(gameId, key, 'buy', dto, { persistNow: false });
  saveAll();
  return dto;
}

function updateEventRecord(record, working) {
  record.state = working;
  record.updatedAt = now();
  record.status = {
    SELECTING: 'DECIDING',
    HOLDING: 'REVEALING',
    ROUND_REVIEW: 'ROUND_REVIEW',
    FINAL_REVIEW: 'REVIEW',
  }[working.phase];
  if (working.phase === 'FINAL_REVIEW') record.endedAt = now();
  record.summary = eventSummary(working);
  updateGame(record);
}

function historyItem(record) {
  const base = {
    gameId: record.id,
    kind: record.kind,
    status: record.status,
    createdAt: record.createdAt,
    endedAt: record.endedAt,
  };
  if (record.kind === 'tech') {
    const summary = record.summary || {};
    return {
      ...base,
      stockAlias: record.state.alias,
      mode: record.state.mode,
      source: record.state.source,
      nodeIndex: record.state.nodeIndex,
      totalReturnPct: summary.totalReturnPct ?? null,
      alphaPct: summary.alphaPct ?? null,
      score: summary.score ?? null,
      grade: summary.grade ?? null,
      tags: summary.tags || [],
    };
  }
  const state = record.state;
  return {
    ...base,
    roundIndex: state.roundIndex,
    phase: state.phase,
    equity: Number(Number(state.equity).toFixed(2)),
    totalReturnPct: Number(((Number(state.equity) / Number(state.initialEquity) - 1) * 100).toFixed(2)),
    collectedCount: state.collected.length,
    casePackVersion: state.casePackVersion,
  };
}

function computeStats(playerId) {
  const games = playerGames(playerId);
  const tech = games.filter((g) => g.kind === 'tech');
  const techFinished = tech.filter((g) => g.status === 'REVIEW' && g.summary);
  const event = games.filter((g) => g.kind === 'event');
  const eventFinished = event.filter((g) => g.status === 'REVIEW');
  const avg = (arr) => (arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2)) : null);
  return {
    tech: {
      games: tech.length,
      finished: techFinished.length,
      avgReturnPct: avg(techFinished.map((g) => Number(g.summary.totalReturnPct))),
      avgAlphaPct: avg(techFinished.map((g) => Number(g.summary.alphaPct))),
      bestScore: techFinished.length ? Math.max(...techFinished.map((g) => Number(g.summary.score))) : null,
      avgScore: avg(techFinished.map((g) => Number(g.summary.score))),
    },
    event: {
      games: event.length,
      finished: eventFinished.length,
      avgReturnPct: avg(
        eventFinished.map((g) => (Number(g.state.equity) / Number(g.state.initialEquity) - 1) * 100)
      ),
      bestReturnPct: eventFinished.length
        ? Number(
            Math.max(...eventFinished.map((g) => (Number(g.state.equity) / Number(g.state.initialEquity) - 1) * 100)).toFixed(2)
          )
        : null,
      avgCollected: avg(eventFinished.map((g) => g.state.collected.length)),
    },
    note: '战绩仅保存在本机数据库中，用于自我对照；不提供排行榜，也不构成任何收益承诺。',
  };
}

async function routeApi(req, res, url, playerId, cookie) {
  const method = req.method || 'GET';
  const p = url.pathname;
  const extra = { 'Set-Cookie': cookie };

  if (method === 'GET' && p === '/api/health') {
    const series = listSeries();
    const info = storeInfo();
    const problems = PACK_PROBLEMS;
    return sendJson(res, 200, {
      status: 'ok',
      dbReady: true,
      dbPersistent: info.persistent,
      dbFile: info.file,
      startedAt: STARTED_AT,
      nodeVersion: process.version,
      historicalSeriesCount: series.length,
      historicalAvailable: usableSeries().length > 0,
      casePackVersion: CASE_PACK.version,
      casePackFictional: CASE_PACK.fictional !== false,
      caseCount: CASE_PACK.cases.length,
      caseTypes: CASE_PACK.eventTypes || {},
      casePackProblems: problems,
      casePackReady: problems.length === 0,
      disclaimer: DISCLAIMER,
    }, extra);
  }
  if (method === 'GET' && p === '/api/theories') {
    return sendJson(res, 200, {
      theories: allTheories(),
      envCards: allEnvCards(),
      principle:
        '外部环境是因，技术信号是观察，用户决策是果：指标描述已经发生的价格行为，不构成对未来的预测，也不构成投资建议。',
    }, extra);
  }
  if (method === 'GET' && p === '/api/event-methods') {
    return sendJson(res, 200, {
      cards: CASE_PACK.cases.map((item) => ({
        id: item.methodCard.id,
        name: item.methodCard.name,
        when: item.methodCard.when,
        risk: item.methodCard.risk,
        theoryIds: item.methodCard.theoryIds,
        caseId: item.caseId,
        date: item.date,
      })),
      casePackVersion: CASE_PACK.version,
      fictional: CASE_PACK.fictional !== false,
      notice: CASE_PACK.notice,
    }, extra);
  }
  if (method === 'GET' && p === '/api/history') {
    const items = playerGames(playerId).slice(0, HISTORY_LIMIT).map(historyItem);
    return sendJson(res, 200, { items, limit: HISTORY_LIMIT }, extra);
  }
  if (method === 'GET' && p === '/api/stats') {
    return sendJson(res, 200, computeStats(playerId), extra);
  }
  if (method === 'DELETE' && p === '/api/history') {
    const games = playerGames(playerId);
    deleteGames(games.map((g) => g.id));
    return sendJson(res, 200, { deleted: games.length }, extra);
  }

  // ---------------- 技术模式
  if (method === 'POST' && p === '/api/games') {
    const body = await readJson(req);
    return sendJson(res, 200, handleTechCreate(body, playerId), extra);
  }
  if (method === 'GET' && p === '/api/games/active') {
    const record = activeGame(playerId, 'tech');
    if (!record) return sendJson(res, 200, { active: null }, extra);
    return sendJson(res, 200, {
      active: {
        gameId: record.id,
        nodeIndex: record.state.nodeIndex,
        totalNodes: NODE_COUNT,
        stockAlias: record.state.alias,
        mode: record.state.mode,
        source: record.state.source,
        updatedAt: record.updatedAt,
      },
    }, extra);
  }
  let m = p.match(/^\/api\/games\/([A-Za-z0-9]+)$/);
  if (method === 'GET' && m) {
    const record = getGame(m[1]);
    if (!record || record.playerId !== playerId || record.kind !== 'tech') {
      throw new HttpError(404, 'GAME_NOT_FOUND', '对局不存在或不属于当前玩家');
    }
    return sendJson(res, 200, record.state.status === 'SETTLED'
      ? techEngine.reviewDto(record.state)
      : techEngine.inPlayDto(record.state), extra);
  }
  m = p.match(/^\/api\/games\/([A-Za-z0-9]+)\/decision$/);
  if (method === 'POST' && m) {
    const body = await readJson(req);
    return sendJson(res, 200, handleTechDecision(body, playerId, m[1]), extra);
  }
  m = p.match(/^\/api\/games\/([A-Za-z0-9]+)\/settle$/);
  if (method === 'POST' && m) {
    const body = await readJson(req);
    return sendJson(res, 200, handleTechSettle(body, playerId, m[1]), extra);
  }

  // ---------------- 事件模式
  if (method === 'POST' && p === '/api/event-games') {
    const body = await readJson(req);
    const id = randomUUID().replace(/-/g, '');
    let state;
    try {
      // 可选 caseIds 仅用于测试/复现；仍必须全部来自已核验的真实案例库。
      state = eventEngine.createState({ caseIds: Array.isArray(body?.caseIds) ? body.caseIds : null });
    } catch (err) {
      throw eventError(err);
    }
    state.gameId = id;
    const record = {
      id,
      playerId,
      kind: 'event',
      status: 'DECIDING',
      createdAt: now(),
      updatedAt: now(),
      endedAt: null,
      summary: eventSummary(state),
      state,
    };
    createGame(record);
    return sendJson(res, 200, eventEngine.stateDto(state), extra);
  }
  if (method === 'GET' && p === '/api/event-games/active') {
    const record = activeGame(playerId, 'event');
    if (!record) return sendJson(res, 200, { active: null }, extra);
    return sendJson(res, 200, {
      active: {
        gameId: record.id,
        roundIndex: record.state.roundIndex,
        totalRounds: EVENT_ROUNDS,
        phase: record.state.phase,
        equity: Number(Number(record.state.equity).toFixed(2)),
        collectedCount: record.state.collected.length,
      },
    }, extra);
  }
  m = p.match(/^\/api\/event-games\/([A-Za-z0-9]+)$/);
  if (method === 'GET' && m) {
    const record = loadEventRecord(playerId, m[1]);
    return sendJson(res, 200, eventEngine.stateDto(record.state), extra);
  }
  if (method === 'DELETE' && m) {
    const record = loadEventRecord(playerId, m[1]);
    deleteGame(record.id);
    return sendJson(res, 200, { deleted: true, gameId: record.id }, extra);
  }
  m = p.match(/^\/api\/event-games\/([A-Za-z0-9]+)\/select$/);
  if (method === 'POST' && m) {
    const body = await readJson(req);
    const record = loadEventRecord(playerId, m[1]);
    const working = structuredClone(record.state);
    let dto;
    try {
      dto = eventEngine.selectCandidate(working, Number(body.roundIndex), String(body.candidateId || ''));
    } catch (err) {
      throw eventError(err);
    }
    record.state = working;
    record.updatedAt = now();
    updateGame(record);
    return sendJson(res, 200, dto, extra);
  }
  m = p.match(/^\/api\/event-games\/([A-Za-z0-9]+)\/buy$/);
  if (method === 'POST' && m) {
    const body = await readJson(req);
    return sendJson(res, 200, handleEventBuy(body, playerId, m[1]), extra);
  }
  m = p.match(/^\/api\/event-games\/([A-Za-z0-9]+)\/reveal$/);
  if (method === 'POST' && m) {
    const body = await readJson(req);
    const record = loadEventRecord(playerId, m[1]);
    const working = structuredClone(record.state);
    let dto;
    try {
      dto = eventEngine.reveal(working, Number(body.roundIndex), Number(body.upTo), body.skip === true);
    } catch (err) {
      throw eventError(err);
    }
    updateEventRecord(record, working);
    return sendJson(res, 200, dto, extra);
  }
  m = p.match(/^\/api\/event-games\/([A-Za-z0-9]+)\/collect$/);
  if (method === 'POST' && m) {
    const body = await readJson(req);
    const record = loadEventRecord(playerId, m[1]);
    const working = structuredClone(record.state);
    let dto;
    try {
      dto = eventEngine.collect(working, Number(body.roundIndex));
    } catch (err) {
      throw eventError(err);
    }
    updateEventRecord(record, working);
    return sendJson(res, 200, dto, extra);
  }
  m = p.match(/^\/api\/event-games\/([A-Za-z0-9]+)\/next$/);
  if (method === 'POST' && m) {
    const record = loadEventRecord(playerId, m[1]);
    const working = structuredClone(record.state);
    let dto;
    try {
      dto = eventEngine.nextRound(working);
    } catch (err) {
      throw eventError(err);
    }
    updateEventRecord(record, working);
    return sendJson(res, 200, dto, extra);
  }

  throw new HttpError(404, 'NOT_FOUND', '接口不存在');
}

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', '不支持的请求方法');
    return;
  }
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const target = path.normalize(path.join(PUBLIC_DIR, pathname));
  const rel = path.relative(PUBLIC_DIR, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    sendError(res, 403, 'FORBIDDEN', '禁止访问');
    return;
  }
  fs.stat(target, (err, stat) => {
    if (err || !stat.isFile()) {
      sendError(res, 404, 'NOT_FOUND', '资源不存在');
      return;
    }
    const ext = path.extname(target).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, ...SECURITY_HEADERS });
      res.end();
      return;
    }
    const cache = ['.html', '.js', '.css', '.json'].includes(ext) ? 'no-cache' : 'public, max-age=86400';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': cache,
      ETag: etag,
      ...SECURITY_HEADERS,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(target);
    stream.on('error', () => {
      if (!res.headersSent) sendError(res, 404, 'NOT_FOUND', '资源不存在');
      else res.destroy();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  });
}

export async function handler(req, res) {
  let playerId = '';
  let cookie = '';
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    ({ playerId, cookie } = resolvePlayer(req));
    if (url.pathname.startsWith('/api/')) {
      await routeApi(req, res, url, playerId, cookie);
      return;
    }
    // 首次访问也种下匿名身份，保证刷新后战绩延续
    res.setHeader('Set-Cookie', cookie);
    serveStatic(req, res, url);
  } catch (err) {
    const extra = cookie ? { 'Set-Cookie': cookie } : {};
    if (err instanceof HttpError) {
      sendError(res, err.status, err.code, err.message, extra);
      return;
    }
    if (err instanceof techEngine.LeakError) {
      console.error('[guard] 防剧透守卫触发：', err.message);
      sendError(res, 500, 'LEAK_GUARD', '内部错误：响应被防剧透守卫拦截', extra);
      return;
    }
    console.error('[error]', err);
    if (!res.headersSent) sendError(res, 500, 'INTERNAL_ERROR', '服务内部错误，请稍后重试', extra);
    else res.destroy();
  }
}

export function createServer() {
  initStore();
  return http.createServer(handler);
}
