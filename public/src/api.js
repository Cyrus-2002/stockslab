// REST 客户端：匿名玩家标识、幂等键生成与弱网安全重试
import { uid } from './format.js';

const PLAYER_KEY = 'pgl_player_id';

export function playerId() {
  try {
    let id = localStorage.getItem(PLAYER_KEY);
    if (!id || id.length < 8) {
      id = uid().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
      localStorage.setItem(PLAYER_KEY, id);
    }
    return id;
  } catch {
    return 'anon-' + uid().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
  }
}

export class ApiError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function request(method, url, body, { retries = 2, idempotent = false } = {}) {
  const headers = { 'X-Player-Id': playerId() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const resp = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
      });
      const text = await resp.text();
      const data = text ? JSON.parse(text) : {};
      if (!resp.ok) {
        const err = data && data.error ? data.error : { code: 'HTTP_' + resp.status, message: '请求失败' };
        // 4xx 属于业务错误，不重试
        if (resp.status >= 400 && resp.status < 500) throw new ApiError(err.code, err.message, resp.status);
        lastError = new ApiError(err.code, err.message, resp.status);
      } else {
        return data;
      }
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) throw err;
      lastError = err;
    }
    if (attempt < retries) {
      // 幂等请求（带 idempotencyKey）可安全重试，不会重复扣款
      if (!idempotent && method !== 'GET') break;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastError || new ApiError('NETWORK', '网络异常，请检查连接后重试', 0);
}

export const newIdempotencyKey = () => uid();

export const api = {
  health: () => request('GET', '/api/health'),
  theories: () => request('GET', '/api/theories'),
  eventMethods: () => request('GET', '/api/event-methods'),
  history: () => request('GET', '/api/history'),
  stats: () => request('GET', '/api/stats'),
  clearHistory: () => request('DELETE', '/api/history'),

  // ---- 技术模式
  createGame: (payload) => request('POST', '/api/games', payload),
  activeGame: () => request('GET', '/api/games/active'),
  getGame: (id) => request('GET', `/api/games/${id}`),
  decision: (id, payload) => request('POST', `/api/games/${id}/decision`, payload, { idempotent: true, retries: 2 }),
  settle: (id, payload) => request('POST', `/api/games/${id}/settle`, payload, { retries: 0 }),

  // ---- 事件模式
  createEventGame: () => request('POST', '/api/event-games', {}),
  activeEventGame: () => request('GET', '/api/event-games/active'),
  getEventGame: (id) => request('GET', `/api/event-games/${id}`),
  selectCandidate: (id, payload) => request('POST', `/api/event-games/${id}/select`, payload, { retries: 1 }),
  buyEvent: (id, payload) => request('POST', `/api/event-games/${id}/buy`, payload, { idempotent: true, retries: 2 }),
  revealEvent: (id, payload) => request('POST', `/api/event-games/${id}/reveal`, payload, { retries: 1 }),
  collectEvent: (id, payload) => request('POST', `/api/event-games/${id}/collect`, payload, { retries: 1 }),
  nextEvent: (id) => request('POST', `/api/event-games/${id}/next`, {}, { retries: 1 }),
  deleteEventGame: (id) => request('DELETE', `/api/event-games/${id}`, undefined, { retries: 0 }),
};
