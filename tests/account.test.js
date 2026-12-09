import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MICRO_PER_CENT,
  buyAndHoldEquityCents,
  executeBuy,
  executeSell,
  floatPnlCentsOf,
  previewBuy,
  previewSell,
  positionFromState,
  positionToState,
  snapshot,
} from '../src/account.js';

const newPos = (fees = true) =>
  positionFromState({
    initialCashCents: 10_000_000,
    cashCents: 10_000_000,
    shares: 0,
    costBasisMicro: 0,
    realizedPnlMicro: 0,
    feesEnabled: fees,
  });

function assertIdentity(pos, close) {
  const equityCents = pos.cashCents + pos.shares * Math.round(close * 100);
  const totalMicro = pos.initialCashCents * MICRO_PER_CENT + pos.realizedPnlMicro + (pos.shares * Math.round(close * 100) * MICRO_PER_CENT - pos.costBasisMicro);
  assert.equal(equityCents * MICRO_PER_CENT, totalMicro, '对账恒等式必须精确成立');
  assert.ok(pos.cashCents >= 0);
  assert.equal(pos.shares % 100, 0);
  assert.ok(pos.costBasisMicro >= 0);
}

test('经典全仓路径：买入 → 卖出 → 再买入 → 终局卖出，对账恒等式每一步成立', () => {
  const pos = newPos();
  const prices = [20, 23.5, 21.2, 25.8];
  executeBuy(pos, prices[0], 1);
  assert.ok(pos.shares > 0);
  assertIdentity(pos, prices[0]);

  executeSell(pos, prices[1], 1);
  assert.equal(pos.shares, 0);
  assert.equal(pos.costBasisMicro, 0);
  assertIdentity(pos, prices[1]);

  executeBuy(pos, prices[2], 1);
  assertIdentity(pos, prices[2]);
  executeSell(pos, prices[3], 1);
  assertIdentity(pos, prices[3]);

  const snap = snapshot(pos, prices[3]);
  assert.equal(snap.floatPnl, 0);
  assert.ok(!Object.is(snap.floatPnl, -0));
});

test('专业分批：买 50% → 加仓 → 满仓再买拒绝 → 剩 1 手按 25% 自动卖 1 手清仓 → 空仓卖拒绝', () => {
  const pos = newPos();
  const price = 30;
  executeBuy(pos, price, 0.5);
  assert.ok(pos.shares > 0);
  assertIdentity(pos, price);
  executeBuy(pos, price, 0.25);
  assertIdentity(pos, price);
  executeBuy(pos, price, 1);
  assertIdentity(pos, price);

  assert.throws(() => executeBuy(pos, price, 1), /现金不足|已满仓/);

  const small = positionFromState({
    initialCashCents: 350000,
    cashCents: 50000,
    shares: 100,
    costBasisMicro: 3000 * 1_000_000,
    realizedPnlMicro: 0,
    feesEnabled: true,
  });
  const preview = previewSell(small, price, 0.25);
  assert.equal(preview.shares, 100);
  assert.equal(preview.clampedToOneLot, true);
  assert.equal(preview.clearsPosition, true);
  executeSell(small, price, 0.25);
  assert.equal(small.shares, 0);
  assertIdentity(small, price);
  assert.throws(() => executeSell(small, price, 1), /空仓/);
});

test('费率与滑点：买入价上浮 0.1%，卖出价下调 0.1%，佣金最低 5 元，印花税仅卖出', () => {
  const pos = newPos(true);
  const preview = previewBuy(pos, 10, 1);
  assert.equal(preview.dealPrice, 10.01);
  const buy = executeBuy(pos, 10, 1);
  assert.ok(buy.fee >= 5);
  assert.equal(buy.stamp, 0);
  const sell = executeSell(pos, 10, 1);
  assert.equal(sell.dealPrice, 9.99);
  assert.ok(sell.stamp > 0);

  const free = newPos(false);
  const freePreview = previewBuy(free, 10, 1);
  assert.equal(freePreview.dealPrice, 10);
  assert.equal(freePreview.fee, 0);
});

test('状态可序列化恢复，且买入躺赢基准含费用时略低', () => {
  const pos = newPos();
  executeBuy(pos, 18.88, 1);
  const restored = positionFromState(JSON.parse(JSON.stringify(positionToState(pos))));
  assert.equal(restored.shares, pos.shares);
  assert.equal(restored.cashCents, pos.cashCents);
  assertIdentity(restored, 19.2);

  const withFee = buyAndHoldEquityCents(10_000_000, 20, 24, true);
  const noFee = buyAndHoldEquityCents(10_000_000, 20, 24, false);
  assert.ok(withFee < noFee);
  assert.ok(noFee > 10_000_000);
});

test('盯市浮动盈亏与成本口径一致', () => {
  const pos = newPos(true);
  executeBuy(pos, 22.4, 0.5);
  const floatPnl = floatPnlCentsOf(pos, 25.1);
  const valueMicro = pos.shares * 2510 * MICRO_PER_CENT;
  assert.ok(Math.abs(floatPnl - Math.round((valueMicro - pos.costBasisMicro) / MICRO_PER_CENT)) <= 1);
});
