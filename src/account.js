// A 股现货多头账务：金额用「分」整数、成本用「微元」整数，规避浮点误差
import {
  ALLOWED_RATIOS,
  COMM_MIN_CENTS,
  COMM_RATE,
  INITIAL_CASH_CENTS,
  LOT_SIZE,
  SLIPPAGE,
  STAMP_RATE,
} from './config.js';

export const MICRO_PER_CENT = 10000;

export const positionFromState = (state) => ({
  initialCashCents: Math.round(Number(state.initialCashCents ?? INITIAL_CASH_CENTS)),
  cashCents: Math.round(Number(state.cashCents ?? INITIAL_CASH_CENTS)),
  shares: Math.round(Number(state.shares ?? 0)),
  costBasisMicro: Math.round(Number(state.costBasisMicro ?? 0)),
  realizedPnlMicro: Math.round(Number(state.realizedPnlMicro ?? 0)),
  feesEnabled: Boolean(state.feesEnabled ?? true),
});

export const positionToState = (pos) => ({
  initialCashCents: pos.initialCashCents,
  cashCents: pos.cashCents,
  shares: pos.shares,
  costBasisMicro: pos.costBasisMicro,
  realizedPnlMicro: pos.realizedPnlMicro,
  feesEnabled: pos.feesEnabled,
});

export const yuan = (cents) => Number((cents / 100).toFixed(2));
const centsOf = (priceYuan) => Math.round(Number(priceYuan) * 100);

export function avgCostOf(pos) {
  if (pos.shares <= 0) return 0;
  return Number((pos.costBasisMicro / pos.shares / 1e6).toFixed(4));
}

export function equityCentsOf(pos, closeYuan) {
  return pos.cashCents + pos.shares * centsOf(closeYuan);
}

export function floatPnlCentsOf(pos, closeYuan) {
  if (pos.shares <= 0) return 0;
  const valueMicro = pos.shares * centsOf(closeYuan) * MICRO_PER_CENT;
  return Math.round((valueMicro - pos.costBasisMicro) / MICRO_PER_CENT);
}

export function previewBuy(pos, priceYuan, ratio) {
  const priceCents = centsOf(priceYuan);
  const dealPriceCents = pos.feesEnabled ? Math.round(priceCents * (1 + SLIPPAGE)) : priceCents;
  const budget = Math.round(pos.cashCents * Number(ratio));
  const unitCost = dealPriceCents * LOT_SIZE * (1 + (pos.feesEnabled ? COMM_RATE : 0));
  let lots = unitCost > 0 ? Math.floor(budget / unitCost) : 0;
  let amount = 0;
  let fee = 0;
  while (lots > 0) {
    amount = dealPriceCents * lots * LOT_SIZE;
    fee = pos.feesEnabled ? Math.max(COMM_MIN_CENTS, Math.round(amount * COMM_RATE)) : 0;
    if (amount + fee <= budget && amount + fee <= pos.cashCents) break;
    lots -= 1;
  }
  amount = dealPriceCents * lots * LOT_SIZE;
  fee = lots > 0 && pos.feesEnabled ? Math.max(COMM_MIN_CENTS, Math.round(amount * COMM_RATE)) : 0;
  return {
    lots,
    shares: lots * LOT_SIZE,
    dealPrice: yuan(dealPriceCents),
    amount: yuan(amount),
    fee: yuan(fee),
    total: yuan(amount + fee),
    affordable: lots > 0,
    reason: lots > 0 ? '' : '现金不足1手',
  };
}

export function executeBuy(pos, priceYuan, ratio) {
  const preview = previewBuy(pos, priceYuan, ratio);
  if (!preview.affordable) throw new Error(preview.reason || '现金不足1手');
  const shares = preview.shares;
  const amountCents = Math.round(preview.amount * 100);
  const feeCents = Math.round(preview.fee * 100);
  pos.cashCents -= amountCents + feeCents;
  pos.costBasisMicro += (amountCents + feeCents) * MICRO_PER_CENT;
  pos.shares += shares;
  return {
    action: 'BUY',
    ratio: Number(ratio),
    refPrice: Number(Number(priceYuan).toFixed(2)),
    dealPrice: preview.dealPrice,
    shares,
    amount: preview.amount,
    fee: preview.fee,
    stamp: 0,
    netIn: -yuan(amountCents + feeCents),
    cashAfter: yuan(pos.cashCents),
    sharesAfter: pos.shares,
    avgCostAfter: avgCostOf(pos),
    realizedPnlAfter: yuan(Math.round(pos.realizedPnlMicro / MICRO_PER_CENT)),
  };
}

export function previewSell(pos, priceYuan, ratio) {
  const priceCents = centsOf(priceYuan);
  const dealPriceCents = pos.feesEnabled ? Math.round(priceCents * (1 - SLIPPAGE)) : priceCents;
  if (pos.shares <= 0) {
    return { shares: 0, dealPrice: yuan(dealPriceCents), amount: 0, commission: 0, stamp: 0, netIn: 0, reason: '当前空仓' };
  }
  const raw = Math.floor((pos.shares * Number(ratio)) / LOT_SIZE) * LOT_SIZE;
  const shares = Math.min(pos.shares, raw >= LOT_SIZE ? raw : LOT_SIZE);
  const amountCents = dealPriceCents * shares;
  const commissionCents = pos.feesEnabled ? Math.max(COMM_MIN_CENTS, Math.round(amountCents * COMM_RATE)) : 0;
  const stampCents = pos.feesEnabled ? Math.round(amountCents * STAMP_RATE) : 0;
  const netInCents = amountCents - commissionCents - stampCents;
  return {
    shares,
    dealPrice: yuan(dealPriceCents),
    amount: yuan(amountCents),
    commission: yuan(commissionCents),
    stamp: yuan(stampCents),
    netIn: yuan(netInCents),
    reason: '',
    clampedToOneLot: raw < LOT_SIZE,
    clearsPosition: shares === pos.shares,
  };
}

export function executeSell(pos, priceYuan, ratio) {
  const preview = previewSell(pos, priceYuan, ratio);
  if (preview.shares <= 0) throw new Error(preview.reason || '当前空仓');
  const shares = preview.shares;
  const netInCents = Math.round(preview.netIn * 100);
  const costRemovedMicro = shares === pos.shares
    ? pos.costBasisMicro
    : Math.round((pos.costBasisMicro * shares) / pos.shares);
  const realizedDeltaMicro = netInCents * MICRO_PER_CENT - costRemovedMicro;
  pos.cashCents += netInCents;
  pos.realizedPnlMicro += realizedDeltaMicro;
  pos.shares -= shares;
  pos.costBasisMicro -= costRemovedMicro;
  if (pos.shares === 0) pos.costBasisMicro = 0;
  return {
    action: 'SELL',
    ratio: Number(ratio),
    refPrice: Number(Number(priceYuan).toFixed(2)),
    dealPrice: preview.dealPrice,
    shares,
    amount: preview.amount,
    fee: preview.commission,
    stamp: preview.stamp,
    netIn: preview.netIn,
    realizedPnlDelta: yuan(Math.round(realizedDeltaMicro / MICRO_PER_CENT)),
    cashAfter: yuan(pos.cashCents),
    sharesAfter: pos.shares,
    avgCostAfter: avgCostOf(pos),
    realizedPnlAfter: yuan(Math.round(pos.realizedPnlMicro / MICRO_PER_CENT)),
    clampedToOneLot: Boolean(preview.clampedToOneLot),
    clearsPosition: Boolean(preview.clearsPosition),
  };
}

export function snapshot(pos, closeYuan) {
  const equity = equityCentsOf(pos, closeYuan);
  const floatPnl = floatPnlCentsOf(pos, closeYuan);
  const initial = pos.initialCashCents;
  return {
    cash: yuan(pos.cashCents),
    shares: pos.shares,
    avgCost: avgCostOf(pos),
    realizedPnl: yuan(Math.round(pos.realizedPnlMicro / MICRO_PER_CENT)),
    floatPnl: yuan(floatPnl),
    floatPct: pos.shares > 0 && pos.costBasisMicro > 0
      ? Number(((floatPnl * MICRO_PER_CENT / pos.costBasisMicro) * 100).toFixed(2))
      : 0,
    equity: yuan(equity),
    totalReturnPct: Number(((equity / initial - 1) * 100).toFixed(2)),
    positionRatio: equity > 0 ? Number(((pos.shares * centsOf(closeYuan)) / equity * 100).toFixed(2)) : 0,
    feesEnabled: pos.feesEnabled,
  };
}

export function buyAndHoldEquityCents(initialCents, entryYuan, exitYuan, feesEnabled) {
  const pos = {
    initialCashCents: initialCents,
    cashCents: initialCents,
    shares: 0,
    costBasisMicro: 0,
    realizedPnlMicro: 0,
    feesEnabled,
  };
  executeBuy(pos, entryYuan, 1);
  executeSell(pos, exitYuan, 1);
  return equityCentsOf(pos, exitYuan);
}

export function accountDto(pos, closeYuan) {
  const base = snapshot(pos, closeYuan);
  base.buyPreview = previewBuy(pos, closeYuan, 1);
  base.sellPreview = previewSell(pos, closeYuan, 1);
  return base;
}

export function assertAllowedRatio(ratio) {
  return ALLOWED_RATIOS.includes(Number(ratio));
}
