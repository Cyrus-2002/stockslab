// 事件模式纯核：选股 → 全仓买入 → 20 日揭示 → 候选对比 → 收招 → 整局复盘
import { DISCLAIMER, EVENT_DAYS, EVENT_INITIAL_CENTS, EVENT_REVEAL_BATCH, EVENT_ROUNDS } from '../config.js';
import { CASE_PACK, PACK_PROBLEMS, caseForRound, casePublicDto, validateSelectedCases } from './cases.js';

class EventError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const INITIAL = EVENT_INITIAL_CENTS / 100;

function selectCaseIds(count = EVENT_ROUNDS, rng = Math.random) {
  const pool = CASE_PACK.cases.filter((item) => item.candidates?.length === 3);
  const picked = [];
  const usedCodes = new Set();
  const usedDates = new Set();
  const kindCounts = {};
  // 优先覆盖不同事件类型，再打散年份与主体；不是按收益挑案例。
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const maxPerKind = Math.ceil(count / Math.max(1, new Set(pool.map((c) => c.eventType)).size)) + 1;
  for (const item of shuffled) {
    const code = item.candidates[0].code;
    const kind = item.eventType || 'announcement';
    if (usedCodes.has(code) || usedDates.has(item.announcementDate)) continue;
    if ((kindCounts[kind] || 0) >= maxPerKind) continue;
    picked.push(item.caseId);
    usedCodes.add(code);
    usedDates.add(item.announcementDate);
    kindCounts[kind] = (kindCounts[kind] || 0) + 1;
    if (picked.length >= count) break;
  }
  for (const item of shuffled) {
    if (picked.length >= count) break;
    if (!picked.includes(item.caseId)) picked.push(item.caseId);
  }
  return picked;
}

export function createState({ caseIds = null, rng = Math.random } = {}) {
  if (PACK_PROBLEMS.length) {
    throw new EventError('CASE_PACK_INCOMPLETE', `案例库存在未通过校验的内容：${PACK_PROBLEMS.slice(0, 3).join('；')}`, 503);
  }
  const selectedIds = caseIds || selectCaseIds(EVENT_ROUNDS, rng);
  if (!Array.isArray(selectedIds)) throw new EventError('CASE_SELECTION_INVALID', 'caseIds 必须是数组', 400);
  if (selectedIds.length !== EVENT_ROUNDS || new Set(selectedIds).size !== EVENT_ROUNDS) {
    throw new EventError('CASE_SELECTION_INVALID', '每局必须包含 10 个不重复的真实案例', caseIds ? 400 : 503);
  }
  const selectedProblems = validateSelectedCases(selectedIds);
  if (selectedProblems.length) {
    throw new EventError(caseIds ? 'UNKNOWN_CASE' : 'CASE_PACK_INCOMPLETE', `本局案例不完整：${selectedProblems.join('；')}`, caseIds ? 400 : 503);
  }
  return {
    version: 2,
    casePackVersion: CASE_PACK.version,
    caseIds: selectedIds,
    roundIndex: 1,
    phase: 'SELECTING',
    equity: INITIAL,
    initialEquity: INITIAL,
    selectedCandidateId: null,
    current: null,
    rounds: [],
    collected: [],
    transition: null,
    finalReview: null,
  };
}

function header(state) {
  const equity = Number(state.equity);
  const initial = Number(state.initialEquity);
  return {
    roundIndex: Number(state.roundIndex),
    totalRounds: EVENT_ROUNDS,
    equity: Number(equity.toFixed(2)),
    initialEquity: Number(initial.toFixed(2)),
    cumulativePnl: Number((equity - initial).toFixed(2)),
    cumulativeReturnPct: Number(((equity / initial - 1) * 100).toFixed(2)),
    collectedCount: state.collected.length,
    casePackVersion: state.casePackVersion,
    caseCount: CASE_PACK.cases.length,
    eventTypes: CASE_PACK.eventTypes || {},
    notice: CASE_PACK.notice,
    disclaimer: DISCLAIMER,
  };
}

function holdingDto(state, full) {
  const current = state.current;
  const item = caseForRound(Number(state.roundIndex), state);
  const cand = item.candidates.find((c) => c.id === current.candidateId);
  const series = cand.series;
  const rawRevealed = Number(current.revealedUpTo);
  const revealed = Number.isInteger(rawRevealed) ? Math.max(0, Math.min(EVENT_DAYS, rawRevealed)) : 0;
  const post = series.postBars.slice(0, revealed);
  const priceNow = post.length ? post[post.length - 1].c : series.buyPrice;
  const equityNow = Number(current.shares) * priceNow;
  return {
    candidateId: cand.id,
    name: cand.name,
    code: cand.code,
    industry: cand.industry,
    buyPrice: Number(series.buyPrice.toFixed(2)),
    shares: Number(current.shares),
    revealedUpTo: revealed,
    totalDays: EVENT_DAYS,
    dayLabel: `T+${revealed} / ${EVENT_DAYS}`,
    priceNow: Number(priceNow.toFixed(2)),
    equityNow: Number(equityNow.toFixed(2)),
    floatPct: Number(((priceNow / series.buyPrice - 1) * 100).toFixed(2)),
    floatPnl: Number((equityNow - Number(current.equityBefore)).toFixed(2)),
    preBars: series.preBars,
    postBars: post,
    bars: [...series.preBars, ...post],
    buyIndex: series.preBars.length - 1,
    full: Boolean(full),
  };
}

function roundReview(state) {
  const current = state.current;
  const item = caseForRound(Number(state.roundIndex), state);
  const chosenId = current.candidateId;
  const bestReturn = Math.max(...item.candidates.map((c) => c.series.postReturnPct));
  const comparison = item.candidates.map((cand) => ({
    id: cand.id,
    name: cand.name,
    code: cand.code,
    role: cand.role,
    industry: cand.industry,
    returnPct: cand.series.postReturnPct,
    buyPrice: Number(cand.series.buyPrice.toFixed(2)),
    settlePrice: Number(cand.series.settlePrice.toFixed(2)),
    isChosen: cand.id === chosenId,
    isBest: Math.abs(cand.series.postReturnPct - bestReturn) < 1e-9,
  }));
  const chosen = comparison.find((c) => c.isChosen);
  const card = item.methodCard;
  return {
    roundIndex: Number(state.roundIndex),
    caseId: item.caseId,
    date: item.date,
    announcementDate: item.announcementDate,
    newsTitle: item.news.title,
    news: item.news,
    dataAudit: item.dataAudit,
    chosen: {
      ...chosen,
      equityBefore: Number(Number(current.equityBefore).toFixed(2)),
      equityAfter: Number(Number(state.equity).toFixed(2)),
      pnl: Number((Number(state.equity) - Number(current.equityBefore)).toFixed(2)),
    },
    comparison,
    bestReturnPct: bestReturn,
    opportunityCostPct: Number((bestReturn - chosen.returnPct).toFixed(2)),
    methodCard: card,
    collected: state.collected.includes(card.id),
    note: '「本轮结果最佳」只是指定历史窗口内的事实标签，不等于买前可确定的最优答案，也不构成对用户投资能力的评分。',
  };
}

function finalReview(state) {
  const rounds = state.rounds.map((record) => {
    const item = caseForRound(Number(record.roundIndex), state);
    const bestReturn = Math.max(...item.candidates.map((c) => c.series.postReturnPct));
    const comparison = item.candidates.map((cand) => ({
      id: cand.id,
      name: cand.name,
      code: cand.code,
      returnPct: cand.series.postReturnPct,
      isChosen: cand.id === record.candidateId,
      isBest: Math.abs(cand.series.postReturnPct - bestReturn) < 1e-9,
    }));
    const best = comparison.find((c) => c.isBest);
    const chosen = comparison.find((c) => c.isChosen);
    return {
      roundIndex: record.roundIndex,
      date: item.date,
      newsTitle: item.news.title,
      chosenName: chosen.name,
      chosenCode: chosen.code,
      news: item.news,
      eventTypeLabel: item.eventTypeLabel || '真实公告',
      buyPrice: record.buyPrice,
      settlePrice: record.settlePrice,
      returnPct: record.returnPct,
      pnl: record.pnl,
      equityBefore: record.equityBefore,
      equityAfter: record.equityAfter,
      bestName: best ? best.name : null,
      bestReturnPct: bestReturn,
      diffPct: Number((bestReturn - chosen.returnPct).toFixed(2)),
      comparison,
      methodCardId: item.methodCard.id,
    };
  });
  const collectedCards = [];
  const missingCards = [];
  for (let i = 1; i <= EVENT_ROUNDS; i += 1) {
    const card = caseForRound(i, state).methodCard;
    if (state.collected.includes(card.id)) {
      collectedCards.push({ id: card.id, name: card.name, when: card.when, risk: card.risk });
    } else {
      missingCards.push({ id: card.id, name: card.name });
    }
  }
  const initial = Number(state.initialEquity);
  const equity = Number(state.equity);
  return {
    initialEquity: Number(initial.toFixed(2)),
    finalEquity: Number(equity.toFixed(2)),
    cumulativePnl: Number((equity - initial).toFixed(2)),
    cumulativeReturnPct: Number(((equity / initial - 1) * 100).toFixed(2)),
    rounds,
    collection: {
      count: collectedCards.length,
      total: EVENT_ROUNDS,
      collected: collectedCards,
      missing: missingCards,
    },
    note: '累计结果按 10 次复利串联计算；每轮对比只描述同一历史窗口内的事实，不生成预测准确率或投资能力评分。',
  };
}

export function stateDto(state) {
  const phase = state.phase;
  const payload = { gameId: state.gameId || '', phase, ...header(state) };
  if (['SELECTING', 'HOLDING', 'ROUND_REVIEW'].includes(phase)) {
    payload.case = casePublicDto(caseForRound(Number(state.roundIndex), state));
    payload.selectedCandidateId = state.selectedCandidateId;
  }
  if (phase === 'SELECTING') payload.transition = state.transition;
  if ((phase === 'HOLDING' || phase === 'ROUND_REVIEW') && state.current) {
    payload.holding = holdingDto(state, phase === 'ROUND_REVIEW');
  }
  if (phase === 'ROUND_REVIEW' && state.current) payload.roundReview = roundReview(state);
  if (phase === 'FINAL_REVIEW') payload.finalReview = state.finalReview || finalReview(state);
  return payload;
}

function checkRound(state, roundIndex) {
  if (Number(roundIndex) !== Number(state.roundIndex)) {
    throw new EventError('ROUND_MISMATCH', `当前为第 ${state.roundIndex} 次出手，提交的轮次 ${roundIndex} 不匹配`, 409);
  }
}

export function selectCandidate(state, roundIndex, candidateId) {
  if (state.phase !== 'SELECTING') throw new EventError('NOT_SELECTING', '当前不在选股阶段', 409);
  checkRound(state, roundIndex);
  const item = caseForRound(roundIndex, state);
  if (!item.candidates.some((c) => c.id === candidateId)) throw new EventError('UNKNOWN_CANDIDATE', '候选不属于本轮事件', 400);
  state.selectedCandidateId = candidateId;
  return stateDto(state);
}

export function buy(state, roundIndex, candidateId) {
  if (state.phase !== 'SELECTING') throw new EventError('NOT_SELECTING', '当前不在选股阶段，无法买入', 409);
  checkRound(state, roundIndex);
  const item = caseForRound(roundIndex, state);
  const cand = item.candidates.find((c) => c.id === candidateId);
  if (!cand) throw new EventError('UNKNOWN_CANDIDATE', '候选不属于本轮事件', 400);
  const equityBefore = Number(state.equity);
  state.current = {
    caseId: item.caseId,
    candidateId: cand.id,
    buyPrice: cand.series.buyPrice,
    shares: equityBefore / cand.series.buyPrice,
    equityBefore,
    revealedUpTo: 1,
  };
  state.selectedCandidateId = cand.id;
  state.phase = 'HOLDING';
  return stateDto(state);
}

export function reveal(state, roundIndex, upTo, skip = false) {
  checkRound(state, roundIndex);
  if (state.phase === 'ROUND_REVIEW') return stateDto(state);
  if (state.phase !== 'HOLDING') throw new EventError('NOT_HOLDING', '当前不在持有揭示阶段', 409);
  const current = state.current;
  const revealed = Number.isInteger(Number(current.revealedUpTo))
    ? Math.max(0, Math.min(EVENT_DAYS, Number(current.revealedUpTo)))
    : 0;
  current.revealedUpTo = revealed;
  const raw = Number(upTo);
  let target = Number.isInteger(raw)
    ? Math.min(EVENT_DAYS, Math.max(1, raw))
    : Math.min(EVENT_DAYS, revealed + EVENT_REVEAL_BATCH);
  if (!skip) target = Math.min(target, revealed + EVENT_REVEAL_BATCH);
  if (target < revealed) target = revealed;
  current.revealedUpTo = target;
  if (target >= EVENT_DAYS) settleRound(state);
  return stateDto(state);
}

function settleRound(state) {
  const current = state.current;
  const item = caseForRound(Number(state.roundIndex), state);
  const cand = item.candidates.find((c) => c.id === current.candidateId);
  const series = cand.series;
  const equityBefore = Number(current.equityBefore);
  const equityAfter = equityBefore * (series.settlePrice / series.buyPrice);
  const retPct = (series.settlePrice / series.buyPrice - 1) * 100;
  state.equity = equityAfter;
  state.rounds.push({
    roundIndex: Number(state.roundIndex),
    caseId: item.caseId,
    candidateId: cand.id,
    buyPrice: Number(series.buyPrice.toFixed(2)),
    settlePrice: Number(series.settlePrice.toFixed(2)),
    equityBefore: Number(equityBefore.toFixed(2)),
    equityAfter: Number(equityAfter.toFixed(2)),
    returnPct: Number(retPct.toFixed(2)),
    pnl: Number((equityAfter - equityBefore).toFixed(2)),
  });
  state.phase = 'ROUND_REVIEW';
}

export function collect(state, roundIndex) {
  checkRound(state, roundIndex);
  if (state.phase !== 'ROUND_REVIEW') throw new EventError('NOT_REVIEW', '本轮复盘后才能收招', 409);
  const cardId = caseForRound(roundIndex, state).methodCard.id;
  if (!state.collected.includes(cardId)) state.collected.push(cardId);
  return stateDto(state);
}

export function nextRound(state) {
  if (state.phase !== 'ROUND_REVIEW') throw new EventError('NOT_REVIEW', '当前不在本轮复盘阶段', 409);
  const currentRound = Number(state.roundIndex);
  if (currentRound >= EVENT_ROUNDS) {
    state.phase = 'FINAL_REVIEW';
    state.finalReview = finalReview(state);
    return stateDto(state);
  }
  const prevCase = caseForRound(currentRound, state);
  const nextCase = caseForRound(currentRound + 1, state);
  state.roundIndex = currentRound + 1;
  state.phase = 'SELECTING';
  state.current = null;
  state.selectedCandidateId = null;
  state.transition = {
    fromDate: prevCase.date,
    toDate: nextCase.date,
    equity: Number(Number(state.equity).toFixed(2)),
    changePct: Number(((Number(state.equity) / Number(state.initialEquity) - 1) * 100).toFixed(2)),
    text: `时间推进到 ${nextCase.date}，当前账户 ${(Number(state.equity) / 10000).toFixed(2)} 万。`,
  };
  return stateDto(state);
}

export { EventError };
