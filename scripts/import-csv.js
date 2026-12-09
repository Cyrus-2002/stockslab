#!/usr/bin/env node
// 导入真实历史日 K CSV（标准列 date,open,high,low,close,volume，可选 symbol,name,market,note）
// 用法：node scripts/import-csv.js --file path/to.csv [--symbol 600000 --name 浦发银行 --market SH]
//        node scripts/import-csv.js --dir data/samples
import fs from 'node:fs';
import path from 'node:path';
import { initStore, upsertSeries, usableSeries } from '../src/store.js';
import { MIN_SERIES_BARS, seriesSummary } from '../src/market/historical.js';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        out[key] = next;
        i += 1;
      } else {
        out[key] = true;
      }
    }
  }
  return out;
}

function parseCsv(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.trim().split(/\r?\n/);
  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const idx = (name) => headers.indexOf(name);
  const missing = ['date', 'open', 'high', 'low', 'close', 'volume'].filter((c) => idx(c) < 0);
  if (missing.length) throw new Error(`缺少列：${missing.join(', ')}`);
  const meta = { symbol: '', name: '', market: '', note: '' };
  const bars = [];
  const seen = new Set();
  for (let i = 1; i < lines.length; i += 1) {
    if (!lines[i].trim()) continue;
    const row = lines[i].split(',');
    const get = (name) => (row[idx(name)] || '').trim();
    const d = get('date');
    if (seen.has(d)) throw new Error(`第 ${i + 1} 行日期重复：${d}`);
    seen.add(d);
    const o = Number(get('open'));
    const h = Number(get('high'));
    const l = Number(get('low'));
    const c = Number(get('close'));
    const v = Number(get('volume') || 0);
    if (![o, h, l, c, v].every(Number.isFinite) || l <= 0) throw new Error(`第 ${i + 1} 行数据非法`);
    if (h < Math.max(o, c) - 1e-6 || l > Math.min(o, c) + 1e-6) throw new Error(`第 ${i + 1} 行 OHLC 关系不合法`);
    bars.push({ d, o, h, l, c, v });
    for (const key of ['symbol', 'name', 'market', 'note']) {
      if (!meta[key] && idx(key) >= 0) meta[key] = get(key);
    }
  }
  bars.sort((a, b) => a.d.localeCompare(b.d));
  return { meta, bars };
}

function importFile(file, overrides) {
  const { meta, bars } = parseCsv(file);
  const merged = {
    symbol: overrides.symbol || meta.symbol || path.basename(file, '.csv').toUpperCase(),
    name: overrides.name || meta.name || path.basename(file, '.csv'),
    market: overrides.market || meta.market || 'UNKNOWN',
    note: overrides.note || meta.note || '',
  };
  if (!bars.length) throw new Error('没有任何数据行');
  const summary = seriesSummary(bars);
  upsertSeries({
    ...merged,
    startDate: bars[0].d,
    endDate: bars[bars.length - 1].d,
    barsCount: bars.length,
    bars,
  });
  return { ...summary, ...merged, usable: bars.length >= MIN_SERIES_BARS };
}

const args = parseArgs(process.argv.slice(2));
if (!args.file && !args.dir) {
  console.error('必须提供 --file 或 --dir');
  process.exit(1);
}
initStore();
const files = [];
if (args.file) files.push(path.resolve(args.file));
if (args.dir) {
  const dir = path.resolve(args.dir);
  for (const name of fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.csv')).sort()) {
    files.push(path.join(dir, name));
  }
}
let failed = 0;
for (const file of files) {
  try {
    const overrides = files.length === 1 ? args : {};
    const summary = importFile(file, overrides);
    console.log(
      `[成功] ${path.basename(file)} → ${summary.symbol} ${summary.name} (${summary.market}) ` +
        `${summary.bars} 根 ${summary.start}~${summary.end} 区间涨跌 ${summary.totalReturnPct}% ` +
        `日波动 ${summary.dailyVolPct}% [${summary.usable ? '可用' : '不可用'}]`
    );
  } catch (err) {
    failed += 1;
    console.error(`[失败] ${path.basename(file)}: ${err.message}`);
  }
}
console.log(`完成：${files.length - failed}/${files.length}，当前可用序列 ${usableSeries().length} 组`);
process.exit(failed ? 1 : 0);
