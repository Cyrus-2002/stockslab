// 轻量持久化：JSON 文件 + 原子替换；单进程内同步写入，天然串行
// 云端函数环境的代码目录通常只读，因此自动回退到系统临时目录。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, HISTORY_LIMIT, SEED_FILE } from './config.js';

const EMPTY = { version: 1, games: {}, idempotency: {}, series: {} };

let db = null;
let activeDbFile = null;
let fallbackUsed = false;
const MAX_GAMES_TOTAL = 400;

function resolveDbFile() {
  if (activeDbFile) return activeDbFile;
  if (process.env.PGL_DB_FILE) {
    activeDbFile = path.resolve(process.env.PGL_DB_FILE);
    fs.mkdirSync(path.dirname(activeDbFile), { recursive: true });
    return activeDbFile;
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.accessSync(DATA_DIR, fs.constants.W_OK);
    activeDbFile = path.join(DATA_DIR, 'store.json');
  } catch {
    fallbackUsed = true;
    const fallback = path.join(os.tmpdir(), 'pan-gan-lab-data');
    fs.mkdirSync(fallback, { recursive: true });
    activeDbFile = path.join(fallback, 'store.json');
  }
  return activeDbFile;
}

function load() {
  if (db) return db;
  resolveDbFile();
  if (fs.existsSync(activeDbFile)) {
    try {
      const raw = fs.readFileSync(activeDbFile, 'utf8');
      const parsed = JSON.parse(raw);
      db = {
        version: parsed.version || 1,
        games: parsed.games || {},
        idempotency: parsed.idempotency || {},
        series: parsed.series || {},
      };
    } catch (err) {
      // 损坏时保留原文件副本，避免下一次写入把历史数据永久覆盖
      try {
        const backup = `${activeDbFile}.corrupt-${Date.now()}`;
        fs.copyFileSync(activeDbFile, backup);
        console.error(`[store] 数据库损坏，已备份到 ${backup}：${err.message}`);
      } catch (backupErr) {
        console.error('[store] 数据库损坏且备份失败：', backupErr.message);
      }
      db = structuredClone(EMPTY);
    }
  } else {
    db = structuredClone(EMPTY);
  }
  seedSeries();
  return db;
}

function seedSeries() {
  if (!fs.existsSync(SEED_FILE)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
    let changed = false;
    for (const item of raw.series || []) {
      // 以 symbol 幂等补齐：既有玩家库也能获得扩充后的真实样本，不覆盖 CSV 导入版本。
      if (db.series[item.symbol]) continue;
      db.series[item.symbol] = {
        ...item,
        createdAt: new Date().toISOString(),
      };
      changed = true;
    }
    if (changed) persist();
  } catch {
    /* 种子数据损坏时保持已有序列，历史模式按可用数据显示 */
  }
}

function persist() {
  const file = resolveDbFile();
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, JSON.stringify(db), 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

export function storeInfo() {
  load();
  return {
    file: activeDbFile,
    persistent: !fallbackUsed && !activeDbFile.startsWith(os.tmpdir()),
    fallback: fallbackUsed,
  };
}

export function initStore() {
  load();
  return db;
}

export function listSeries() {
  return Object.values(load().series);
}

export function usableSeries() {
  return listSeries().filter((s) => Array.isArray(s.bars) && s.bars.length >= 216);
}

export function upsertSeries(item) {
  const store = load();
  store.series[item.symbol] = {
    ...item,
    createdAt: item.createdAt || new Date().toISOString(),
  };
  persist();
}

export function createGame(record) {
  const store = load();
  store.games[record.id] = record;
  trimPlayerGames(record.playerId);
  trimGlobalGames();
  persist();
}

function trimGlobalGames() {
  const store = load();
  const games = Object.values(store.games).sort((a, b) =>
    String(b.createdAt).localeCompare(String(a.createdAt))
  );
  for (const game of games.slice(MAX_GAMES_TOTAL)) {
    delete store.games[game.id];
    delete store.idempotency[game.id];
  }
}

function trimPlayerGames(playerId) {
  const store = load();
  const games = Object.values(store.games)
    .filter((g) => g.playerId === playerId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const excess = games.slice(HISTORY_LIMIT);
  for (const game of excess) {
    delete store.games[game.id];
    delete store.idempotency[game.id];
  }
}

export function getGame(id) {
  return load().games[id] || null;
}

export function updateGame(record, { persistNow = true } = {}) {
  const store = load();
  store.games[record.id] = record;
  if (persistNow) persist();
}

export function deleteGame(id) {
  deleteGames([id]);
}

export function deleteGames(ids) {
  const store = load();
  for (const id of ids) {
    delete store.games[id];
    delete store.idempotency[id];
  }
  persist();
}

export function playerGames(playerId) {
  return Object.values(load().games)
    .filter((g) => g.playerId === playerId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function activeGame(playerId, kind) {
  return playerGames(playerId)
    .filter((g) => g.kind === kind && isActive(g))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0] || null;
}

function isActive(game) {
  if (game.status === 'REVIEW') return false;
  if (game.kind === 'event') {
    const phase = game.state && game.state.phase;
    return phase !== 'FINAL_REVIEW';
  }
  return game.status === 'DECIDING';
}

export function getIdempotent(gameId, key) {
  const store = load();
  const bucket = store.idempotency[gameId];
  if (!bucket || !Object.prototype.hasOwnProperty.call(bucket, key)) return null;
  return bucket[key] || null;
}

export function setIdempotent(gameId, key, endpoint, response, { persistNow = true } = {}) {
  const store = load();
  if (!store.idempotency[gameId] || typeof store.idempotency[gameId] !== 'object') {
    store.idempotency[gameId] = Object.create(null);
  }
  // 使用 defineProperty，避免 "__proto__" 等键触发原型写入
  Object.defineProperty(store.idempotency[gameId], key, {
    value: { endpoint, response, createdAt: new Date().toISOString() },
    enumerable: true,
    configurable: true,
    writable: true,
  });
  if (persistNow) persist();
}

export function saveAll() {
  persist();
}

export function recentScriptIds(playerId, limit = 2) {
  return playerGames(playerId)
    .filter((g) => g.kind === 'tech')
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, limit)
    .map((g) => (g.state && g.state.reveal ? g.state.reveal.scriptId : null))
    .filter(Boolean);
}

export function dbFile() {
  return resolveDbFile();
}

export { path };
