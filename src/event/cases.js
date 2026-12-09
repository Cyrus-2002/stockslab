// 事件模式真实案例库：巨潮资讯网公告 + 新浪财经真实前复权日线。
// 不生成行情；每条案例保留 announcementId / pdfUrl / 数据口径与审计信息。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVENT_DAYS, EVENT_PRE_BARS, EVENT_ROUNDS } from '../config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const readSeed = (name) => JSON.parse(fs.readFileSync(path.resolve(here, '../../seed', name), 'utf8'));
const raw = readSeed('real-event-cases.json');
// 旧对局没有 caseIds，仍按原 10 例与原顺序恢复，不能因扩充案例库而错位。
const legacyRaw = readSeed('legacy-event-cases.json');

export const CASE_PACK_VERSION = raw.version;
export const FICTIONAL_NOTICE = raw.notice;
export const CASE_PACK = raw;
export const LEGACY_CASE_PACK = legacyRaw;
export const CASE_PACK_FICTIONAL = Boolean(raw.fictional);

const PRE_BARS = EVENT_PRE_BARS;
const POST_DAYS = EVENT_DAYS;

export function caseById(caseId, pack = CASE_PACK) {
  return pack.cases.find((item) => item.caseId === caseId) || null;
}

export function caseForRound(roundIndex, state = null) {
  if (Array.isArray(state?.caseIds)) {
    return caseById(state.caseIds[Number(roundIndex) - 1], CASE_PACK);
  }
  return legacyRaw.cases[Number(roundIndex) - 1] || null;
}

function validateCase(item) {
  const problems = [];
  if (!item) return ['案例不存在'];
  if (item.fictional !== false || item.verification !== 'official_announcement_and_real_daily_bars') {
    problems.push(`${item.caseId} 缺少真实公告/行情核验标记`);
  }
  if (!item.news?.announcementId || !/^https:\/\/static\.cninfo\.com\.cn\//.test(item.news?.pdfUrl || '')) {
    problems.push(`${item.caseId} 缺少可追溯的巨潮公告编号或原文链接`);
  }
  if (!item.dataAudit?.priceSource || !item.dataAudit?.window) {
    problems.push(`${item.caseId} 缺少行情来源与窗口口径`);
  }
  if (!Array.isArray(item.candidates) || item.candidates.length !== 3) {
    problems.push(`${item.caseId} 候选数量应为 3`);
    return problems;
  }
  const subjectCount = item.candidates.filter((c) => c.role === 'subject').length;
  if (subjectCount !== 1) problems.push(`${item.caseId} 必须且只能有一个公告主体`);
  for (const cand of item.candidates) {
    if (!/^\d{6}$/.test(cand.code || '') || cand.id !== cand.code) {
      problems.push(`${item.caseId} ${cand.id} 缺少真实证券代码`);
    }
    const series = cand.series;
    if (!series.buyPrice || !series.settlePrice) problems.push(`${item.caseId} ${cand.id} 缺少有效买入价或第 20 日结算价`);
    if (series.postBars.length !== POST_DAYS) problems.push(`${item.caseId} ${cand.id} 后续交易日数量应为 ${POST_DAYS}`);
    if (series.preBars.length !== PRE_BARS) problems.push(`${item.caseId} ${cand.id} 公告前 K 线数量应为 ${PRE_BARS}`);
    if (series.postBars[0]?.d !== 'T+1' || series.preBars.at(-1)?.d !== 'T-0') {
      problems.push(`${item.caseId} ${cand.id} 窗口标签不符合“公告前 / 公告后首个交易日”口径`);
    }
    const expectedReturn = (series.settlePrice / series.buyPrice - 1) * 100;
    if (!Number.isFinite(expectedReturn) || Math.abs(expectedReturn - series.postReturnPct) > 0.02) {
      problems.push(`${item.caseId} ${cand.id} 收益与买卖价格不一致`);
    }
    for (const bar of [...series.preBars, ...series.postBars]) {
      if (![bar.o, bar.h, bar.l, bar.c, bar.v].every(Number.isFinite)) {
        problems.push(`${item.caseId} ${cand.id} 存在非有限行情字段`);
        break;
      }
    }
  }
  return problems;
}

export function validatePack(pack = raw) {
  const cases = pack.cases;
  const problems = [];
  if (!Array.isArray(cases) || cases.length < EVENT_ROUNDS) {
    problems.push(`案例数量至少应为 ${EVENT_ROUNDS}，实际 ${cases?.length || 0}`);
  }
  if (pack.fictional !== false) problems.push('正式事件包不得标记为虚构');
  const ids = new Set();
  for (const item of cases || []) {
    if (ids.has(item.caseId)) problems.push(`案例编号重复：${item.caseId}`);
    ids.add(item.caseId);
    problems.push(...validateCase(item));
  }
  return problems;
}

// 启动时核验整个库；健康检查如实暴露数据问题。
export const PACK_PROBLEMS = validatePack();

export function validateSelectedCases(caseIds) {
  return caseIds.flatMap((id) => validateCase(caseById(id)));
}

function preTradeStats(cand) {
  const bars = cand.series.preBars;
  const closes = bars.map((b) => b.c);
  const volumes = bars.map((b) => b.v);
  const returns = [];
  for (let i = Math.max(1, closes.length - 20); i < closes.length; i += 1) {
    returns.push(closes[i] / closes[i - 1] - 1);
  }
  const mean = returns.reduce((a, b) => a + b, 0) / (returns.length || 1);
  const variance = returns.reduce((a, b) => a + (b - mean) ** 2, 0) / (returns.length || 1);
  const avg20 = volumes.slice(-20).reduce((a, b) => a + b, 0) / Math.min(20, volumes.length);
  const avg5 = volumes.slice(-5).reduce((a, b) => a + b, 0) / Math.min(5, volumes.length);
  const high20 = Math.max(...bars.slice(-20).map((b) => b.h));
  const low20 = Math.min(...bars.slice(-20).map((b) => b.l));
  return {
    volatility20Pct: Number((Math.sqrt(variance) * 100).toFixed(2)),
    volumeRatio5to20: Number((avg5 / avg20).toFixed(2)),
    range20Pct: Number(((high20 / low20 - 1) * 100).toFixed(2)),
    // 公告前最后一根日 K 收盘参考，不是 T+1 开盘成交价。
    lastClose: Number(closes.at(-1).toFixed(2)),
  };
}

export function casePublicDto(item) {
  return {
    caseId: item.caseId,
    date: item.date,
    announcementDate: item.announcementDate,
    session: item.session,
    time: item.time,
    eventType: item.eventType || 'announcement',
    eventTypeLabel: item.eventTypeLabel || '真实公告',
    fictional: false,
    verification: item.verification,
    news: item.news,
    hint: item.hint,
    marketSummary: item.marketSummary || null,
    dataAudit: {
      priceSource: item.dataAudit.priceSource,
      announcementSource: item.dataAudit.announcementSource,
      profileSource: item.dataAudit.profileSource || null,
      window: item.dataAudit.window,
      adjustment: item.dataAudit.adjustment,
    },
    candidates: item.candidates.map((cand) => ({
      id: cand.id,
      name: cand.name,
      code: cand.code,
      role: cand.role,
      peerKind: cand.peerKind || (cand.role === 'subject' ? 'subject' : 'industry'),
      industry: cand.industry,
      business: cand.business,
      exposure: cand.exposure,
      risk: cand.risk,
      ret5Pct: cand.series.ret5Pct,
      ret20Pct: cand.series.ret20Pct,
      preTrade: preTradeStats(cand),
      preBars: cand.series.preBars,
      sparkline: cand.series.preBars.map((bar) => bar.c),
    })),
  };
}
