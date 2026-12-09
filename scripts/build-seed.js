#!/usr/bin/env node
// 把 data/samples 下的示范 CSV 转成可直接随包部署的 seed/historical-samples.json
// 用法：node scripts/build-seed.js [源CSV目录] [输出文件]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const srcDir = path.resolve(process.argv[2] || path.join(root, '..', 'pan-gan-lab', 'data', 'samples'));
const outFile = path.resolve(process.argv[3] || path.join(root, 'seed', 'historical-samples.json'));

function parseCsv(text) {
  const rows = text.trim().split(/\r?\n/).map((line) => line.split(','));
  const headers = rows[0].map((h) => h.trim());
  const idx = (name) => headers.indexOf(name);
  const bars = [];
  let meta = {};
  for (const row of rows.slice(1)) {
    if (!row.length || !row[0]) continue;
    const get = (name) => (row[idx(name)] || '').trim();
    bars.push({
      d: get('date'),
      o: Number(get('open')),
      h: Number(get('high')),
      l: Number(get('low')),
      c: Number(get('close')),
      v: Number(get('volume')),
    });
    if (!meta.symbol) {
      meta = { symbol: get('symbol'), name: get('name'), market: get('market'), note: get('note') };
    }
  }
  bars.sort((a, b) => a.d.localeCompare(b.d));
  return { meta, bars };
}

const series = [];
if (fs.existsSync(srcDir)) {
  for (const file of fs.readdirSync(srcDir).filter((f) => f.endsWith('.csv')).sort()) {
    const { meta, bars } = parseCsv(fs.readFileSync(path.join(srcDir, file), 'utf8'));
    if (bars.length < 216) {
      console.warn(`[skip] ${file} 仅 ${bars.length} 根，少于 216 根`);
      continue;
    }
    series.push({
      symbol: meta.symbol || path.basename(file, '.csv').toUpperCase(),
      name: meta.name || path.basename(file, '.csv'),
      market: meta.market || 'DEMO',
      startDate: bars[0].d,
      endDate: bars[bars.length - 1].d,
      barsCount: bars.length,
      bars,
      note: meta.note || '合成示范数据（非真实股票），用于验证导入与匿名回放流水线。',
    });
    console.log(`[ok] ${file} → ${series[series.length - 1].symbol} ${bars.length} 根`);
  }
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify({ generatedAt: new Date().toISOString(), series }, null, 0));
console.log(`[done] 写入 ${outFile}（${series.length} 组序列）`);
