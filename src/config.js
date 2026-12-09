// 全局配置：交易常量、对局结构、存储路径
// 金额统一使用「分」整数与「微元」整数（1 元 = 1e6 微元），避免浮点误差。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');

const env = (name, fallback) => (process.env[name] && String(process.env[name]).trim() !== '' ? process.env[name] : fallback);

export const PORT = Number.parseInt(env('PORT', '8000'), 10);
export const HOST = env('HOST', '0.0.0.0');
export const DATA_DIR = path.resolve(env('PGL_DATA_DIR', path.join(ROOT, 'data')));
export const DB_FILE = path.resolve(env('PGL_DB_FILE', path.join(DATA_DIR, 'store.json')));
export const PUBLIC_DIR = path.resolve(env('PGL_PUBLIC_DIR', path.join(ROOT, 'public')));
export const SEED_FILE = path.resolve(env('PGL_SEED_FILE', path.join(ROOT, 'seed', 'historical-samples.json')));
export const COOKIE_NAME = 'pgl_pid';
export const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;
export const COOKIE_SECURE = String(env('PGL_COOKIE_SECURE', 'false')).toLowerCase() === 'true';

// ------------------------------------------------------------ 对局结构
export const WARMUP_BARS = 60;
export const PRE_BARS = 50;
export const NODE_COUNT = 10;
export const FIRST_NODE_INDEX = WARMUP_BARS + PRE_BARS - 1; // 109
export const SEG_MIN = 8;
export const SEG_MAX = 14;
export const FINAL_MIN = 10;
export const FINAL_MAX = 14;
export const VISIBLE_MIN = 156;
export const VISIBLE_MAX = 180;

// ------------------------------------------------------------ 交易规则
export const INITIAL_CASH_CENTS = 10_000_000; // 100,000.00 元
export const LOT_SIZE = 100;
export const LIMIT_PCT = 0.1;
export const COMM_RATE = 0.00025;
export const COMM_MIN_CENTS = 500; // 5.00 元
export const STAMP_RATE = 0.0005;
export const SLIPPAGE = 0.001;
export const ALLOWED_RATIOS = [0.25, 0.5, 1.0];
export const PRICE_MIN = 12.0;
export const PRICE_MAX = 45.0;
export const DRAWDOWN_WARN = 0.08;
export const DRAWDOWN_DANGER = 0.15;

// ------------------------------------------------------------ 事件模式
export const EVENT_INITIAL_CENTS = 100_000_000; // 1,000,000.00 元
export const EVENT_ROUNDS = 10;
export const EVENT_DAYS = 20;
export const EVENT_PRE_BARS = 30;
export const EVENT_CASE_PACK_VERSION = 'real-cninfo-sina-2026.12.5';
export const EVENT_REVEAL_BATCH = 5;

export const HISTORY_LIMIT = 50;
export const DISCLAIMER = '本网站行情仅供盘感与技术分析模拟训练，不构成任何投资建议。';
