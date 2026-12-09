// 事件模式：读公告 → 比较真实候选 → 全仓买入 → 20 日逐日揭示 → 本轮/整局复盘
import { api, newIdempotencyKey } from './api.js';
import { KChart } from './chart.js?v=20261205-event-ui-2';
import { attachGestures } from './gestures.js';
import { el, clearNode, fmtMoney, fmtPct, fmtPrice, fmtWan, dirClass } from './format.js';
import { settings, saveSettings, toast, confirmDialog, openDrawer, showView } from './ui.js';
import { openReview, renderEventReview } from './review.js?v=20261205-event-ui';

const SPEED_MS = { '1x': 240, '2x': 105, instant: 0 };
const SPEED_LABEL = { '1x': '1×', '2x': '2×', instant: '瞬移' };
const $ = (id) => document.getElementById(id);
const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const eventGame = {
  gameId: null,
  state: null,
  chart: null,
  detach: null,
  locked: false,
  showHolding: false,
  playing: false,
  paused: false,

  init() {
    $('event-main-btn').addEventListener('click', () => this.onMainAction());
    $('btn-event-back').addEventListener('click', () => this.leave());
    $('btn-event-theories').addEventListener('click', () => openDrawer('drawer-theories', { focus: 'methods' }));
  },

  async startNew() {
    const epoch = (this.epoch = (this.epoch || 0) + 1);
    try {
      const state = await api.createEventGame();
      if (this.epoch !== epoch) return;
      this.gameId = state.gameId;
      showView('event');
      this.applyState(state);
    } catch (err) {
      if (this.epoch !== epoch) return;
      toast(err.message || '开局失败，请重试', 'error');
    }
  },

  async resume(gameId) {
    const epoch = (this.epoch = (this.epoch || 0) + 1);
    try {
      const state = await api.getEventGame(gameId);
      if (this.epoch !== epoch) return;
      this.gameId = state.gameId;
      showView('event');
      this.applyState(state);
    } catch (err) {
      if (this.epoch !== epoch) return;
      toast(err.message || '恢复训练局失败', 'error');
    }
  },

  async restart() {
    const ok = await confirmDialog({
      title: '重新开局？',
      text: '将清除本局已完成的出手记录与图鉴收集，并从真实案例库重新抽取 10 次事件。',
      confirmText: '重新开局',
      cancelText: '继续本局',
      danger: true,
    });
    if (!ok) return;
    if (this.gameId) {
      try {
        await api.deleteEventGame(this.gameId);
      } catch {
        /* 已不存在时忽略 */
      }
    }
    this.gameId = null;
    await this.startNew();
  },

  leave() {
    this.epoch = (this.epoch || 0) + 1;
    this.playing = false;
    this.paused = false;
    this.locked = false;
    if (this.chart) this.chart.cancelPlay();
    this.destroyChart();
    showView('home');
    if (this.onLeave) this.onLeave();
  },

  // ------------------------------------------------------------------ 状态应用
  applyState(state) {
    this.state = state;
    this.locked = false;
    this.showHolding = false;
    this.paused = false;
    this.renderHeader();
    this.renderBody();
    this.renderDock();
    if (state.phase === 'HOLDING') this.playReveal();
  },

  renderHeader() {
    const s = this.state;
    $('event-round-badge').textContent = `第 ${s.roundIndex} 次 / ${s.totalRounds}`;
    $('event-date').textContent = s.case ? `决策日 ${s.case.date}` : '—';
    $('event-date').title = s.case ? `公告日 ${s.case.announcementDate || s.case.date}` : '';
    $('event-equity').textContent = fmtWan(s.equity);
    const cum = $('event-cum');
    cum.textContent = `累计 ${fmtPct(s.cumulativeReturnPct)}`;
    cum.className = `equity-sub ${dirClass(s.cumulativeReturnPct)}`;
    $('event-gallery').textContent = `图鉴 ${s.collectedCount}/${s.totalRounds}`;
  },

  renderBody() {
    const body = $('event-body');
    if (!this.showHolding) this.destroyChart();
    clearNode(body);
    const s = this.state;
    if (s.phase === 'SELECTING') this.renderSelecting(body);
    else if (s.phase === 'HOLDING') this.renderHolding(body);
    else if (s.phase === 'ROUND_REVIEW') this.renderRoundReview(body);
  },

  // ------------------------------------------------------------------ 选股阶段
  renderSelecting(body) {
    const s = this.state;
    const c = s.case;
    if (s.transition) {
      body.append(
        el('div', { class: 'transition-card' }, [
          el('b', { text: `时间推进：${s.transition.fromDate} → ${s.transition.toDate}` }),
          el('p', { text: s.transition.text }),
        ])
      );
    }

    const factChips = el('div', { class: 'brief-facts' }, [
      el('span', { text: `公告日 ${c.announcementDate || c.date}` }),
      el('span', { text: `T+1 开盘决策价` }),
      el('span', { text: `T+20 收盘结算` }),
    ]);
    const excerpt = c.news.excerpt
      ? el('blockquote', { class: 'news-excerpt' }, [
          el('span', { class: 'excerpt-label', text: '原文事实摘句' }),
          el('p', { text: c.news.excerpt }),
        ])
      : null;
    const audit = el('details', { class: 'source-details' }, [
      el('summary', { text: '数据来源与口径' }),
      el('p', { text: `行情：${c.dataAudit.priceSource}` }),
      el('p', { text: c.dataAudit.window }),
      el('p', { text: c.dataAudit.adjustment }),
      c.dataAudit.profileSource ? el('p', { text: `公司资料：${c.dataAudit.profileSource}` }) : null,
    ]);
    body.append(
      el('article', { class: 'briefing-card' }, [
        el('div', { class: 'briefing-top' }, [
          el('span', { class: 'news-label real', text: `真实公告 · ${c.eventTypeLabel || '历史复盘'}` }),
          el('span', { class: 'verify-mark', text: '公告与行情可追溯' }),
        ]),
        el('h2', { class: 'news-title', text: c.news.title }),
        el('p', { class: 'news-body', text: c.news.body }),
        excerpt,
        el('div', { class: 'news-actions' }, [
          c.news.pdfUrl
            ? el('a', { class: 'source-link primary-link', href: c.news.pdfUrl, target: '_blank', rel: 'noopener noreferrer', text: '阅读公告原文 PDF ↗' })
            : null,
          el('span', { class: 'news-source', text: `${c.news.source} · 编号 ${c.news.announcementId}` }),
        ]),
        factChips,
        audit,
      ])
    );

    body.append(
      el('details', { class: 'hint-panel' }, [
        el('summary', {}, [
          el('span', { text: '分析框架' }),
          el('small', { text: '不含答案 · 点击展开' }),
        ]),
        el('p', { class: 'hint-q', text: c.hint.question }),
        el('p', { class: 'hint-detail', text: c.hint.detail }),
      ])
    );

    if (c.marketSummary) {
      body.append(
        el('p', { class: 'market-summary' }, [
          el('span', { text: `上一交易日 ${c.marketSummary.index} ${fmtPct(c.marketSummary.changePct)}` }),
          el('span', { text: c.marketSummary.breadth }),
        ])
      );
    }

    body.append(
      el('section', { class: 'candidate-section' }, [
        el('div', { class: 'candidate-head' }, [
          el('div', {}, [
            el('p', { class: 'section-kicker', text: 'YOUR MOVE' }),
            el('strong', { text: '选择一只候选股票' }),
          ]),
          el('span', { class: 'muted candidate-tip', text: '买前可改选 · 全仓买入' }),
        ]),
        el('div', { class: 'stock-list' }, c.candidates.map((cand) => this.renderCandidate(cand, s.selectedCandidateId)))
      ])
    );
  },

  renderCandidate(cand, selectedId) {
    const selected = selectedId === cand.id;
    const spark = el('canvas', { class: 'spark', width: 192, height: 64, 'aria-hidden': 'true' });
    const roleText = cand.role === 'subject'
      ? '公告主体'
      : cand.peerKind === 'industry' ? '同业对照 · 非公告主体' : '市场对照 · 非公告主体';
    const main = el('button', {
      class: 'candidate-select',
      type: 'button',
      'aria-pressed': selected ? 'true' : 'false',
      'data-candidate-id': cand.id,
    }, [
      el('div', { class: 'stock-top' }, [
        el('div', { class: 'stock-identity' }, [
          el('span', { class: 'stock-name', text: cand.name }),
          el('span', { class: 'stock-code', text: cand.code }),
          el('span', { class: `role-chip ${cand.role === 'subject' ? 'subject' : 'peer'}`, text: roleText }),
        ]),
        el('span', { class: 'pick-mark', hidden: !selected, text: '已选' }),
      ]),
      el('p', { class: 'stock-industry', text: cand.industry }),
      el('div', { class: 'stock-stats' }, [
        el('div', {}, [el('small', { text: '近 5 日' }), el('b', { class: dirClass(cand.ret5Pct), text: fmtPct(cand.ret5Pct) })]),
        el('div', {}, [el('small', { text: '近 20 日' }), el('b', { class: dirClass(cand.ret20Pct), text: fmtPct(cand.ret20Pct) })]),
        el('div', { class: 'stock-vol' }, [el('small', { text: '量能 5/20 日' }), el('b', { text: `${cand.preTrade.volumeRatio5to20.toFixed(2)}×` })]),
        spark,
      ]),
    ]);
    main.addEventListener('click', () => this.select(cand.id));
    const details = el('details', { class: 'candidate-details' }, [
      el('summary', { text: '公司资料与对照口径' }),
      el('p', { class: 'stock-desc', text: cand.business || '公司资料未采集，请以公告与定期报告为准。' }),
      el('p', { class: 'stock-desc', text: cand.exposure }),
      el('p', { class: 'stock-risk', text: cand.risk }),
    ]);
    const card = el('article', { class: `stock-card ${selected ? 'selected' : ''}`, 'data-card-id': cand.id }, [main, details]);
    requestAnimationFrame(() => drawSparkline(spark, cand.sparkline, cand.ret20Pct));
    return card;
  },

  async select(candidateId) {
    if (this.locked || this.state.phase !== 'SELECTING') return;
    this.state.selectedCandidateId = candidateId;
    document.querySelectorAll('#event-body [data-card-id]').forEach((card) => {
      const selected = card.dataset.cardId === candidateId;
      card.classList.toggle('selected', selected);
      const button = card.querySelector('.candidate-select');
      if (button) button.setAttribute('aria-pressed', selected ? 'true' : 'false');
      const mark = card.querySelector('.pick-mark');
      if (mark) mark.hidden = !selected;
    });
    this.renderDock();
    try {
      await api.selectCandidate(this.gameId, { roundIndex: this.state.roundIndex, candidateId });
    } catch {
      /* 选择只是本地即时反馈，最终以买入请求中的 candidateId 为准 */
    }
  },

  // ------------------------------------------------------------------ 买入与揭示
  async buy() {
    const s = this.state;
    if (this.locked || s.phase !== 'SELECTING' || !s.selectedCandidateId) return;
    this.locked = true;
    this.renderDock();
    try {
      const state = await api.buyEvent(this.gameId, {
        roundIndex: s.roundIndex,
        candidateId: s.selectedCandidateId,
        idempotencyKey: newIdempotencyKey(),
      });
      this.applyState(state);
    } catch (err) {
      this.locked = false;
      this.renderDock();
      toast(err.message || '买入失败，请重试', 'error');
    }
  },

  async playReveal() {
    if (this.playing) {
      if (this.chart) this.chart.pausePlay(this.paused);
      return;
    }
    this.playing = true;
    const epoch = this.epoch || 0;
    const gameId = this.gameId;
    try {
      let state = this.state;
      while (state.phase === 'HOLDING' && !this.paused && !this.locked) {
        if ((this.epoch || 0) !== epoch || this.gameId !== gameId) break;
        const revealed = state.holding.revealedUpTo;
        const target = Math.min(revealed + 5, 20);
        const next = await api.revealEvent(gameId, { roundIndex: state.roundIndex, upTo: target });
        if ((this.epoch || 0) !== epoch || this.gameId !== gameId || this.locked) break;
        await this.animateReveal(next, revealed);
        if (this.locked) break;
        state = next;
        this.state = next;
        if (next.phase !== 'HOLDING') break;
        if (this.paused) break;
      }
      if ((this.epoch || 0) !== epoch) return;
      if (state.phase === 'ROUND_REVIEW') {
        this.playing = false;
        this.applyState(state);
        return;
      }
    } catch (err) {
      if ((this.epoch || 0) === epoch) toast(err.message || '揭示失败，请重试', 'error');
    }
    this.playing = false;
    this.renderDock();
  },

  async animateReveal(next, previousCount) {
    const holding = next.holding;
    const newBars = holding.postBars.slice(previousCount);
    this.renderHeader();
    if (!newBars.length) {
      this.updateHoldingMetrics(next);
      return;
    }
    if (!this.chart) {
      this.renderHolding($('event-body'), next);
      return;
    }
    const speed = reduceMotion() ? 0 : SPEED_MS[settings.speed] ?? 240;
    if (speed === 0) {
      this.chart.appendSeries(newBars, {});
      this.chart.scrollToLatest(false);
      this.chart.render();
      this.updateHoldingMetrics(next);
      return;
    }
    await new Promise((resolve) => {
      this.chart.playBars(newBars, {}, {
        speedMs: speed,
        onBar: (bar) => this.updateHoldingMetrics(next, bar),
        onDone: resolve,
      });
    });
  },

  togglePause() {
    if (!this.state || this.state.phase !== 'HOLDING' || this.locked) return;
    this.paused = !this.paused;
    if (this.chart) this.chart.pausePlay(this.paused);
    if (!this.paused) this.playReveal();
    this.renderDock();
  },

  cycleSpeed() {
    const order = ['1x', '2x', 'instant'];
    const next = order[(order.indexOf(settings.speed) + 1) % order.length];
    saveSettings({ speed: next });
    this.renderDock();
  },

  async skipReveal() {
    if (this.state.phase !== 'HOLDING' || this.locked) return;
    this.locked = true;
    this.paused = false;
    if (this.chart) this.chart.skipPlay();
    this.renderDock();
    try {
      const state = await api.revealEvent(this.gameId, { roundIndex: this.state.roundIndex, upTo: 20, skip: true });
      if (this.chart) this.chart.cancelPlay();
      this.playing = false;
      this.applyState(state);
    } catch (err) {
      this.locked = false;
      this.renderDock();
      toast(err.message || '跳过失败，请重试', 'error');
    }
  },

  // ------------------------------------------------------------------ 持有阶段
  renderHolding(body, state = this.state) {
    const holding = state.holding;
    clearNode(body);
    const metrics = el('div', { class: 'holding-metrics', id: 'event-holding-metrics' });
    const wrap = el('div', { class: 'holding-canvas-wrap' });
    const main = el('canvas');
    const overlay = el('canvas', { class: 'overlay-canvas' });
    wrap.append(main, overlay);
    const progress = el('div', { class: 'reveal-progress', 'aria-label': '20 日揭示进度' }, [
      el('i', { id: 'event-reveal-progress' }),
    ]);
    body.append(
      el('section', { class: 'holding-card' }, [
        el('div', { class: 'holding-head' }, [
          el('div', { class: 'holding-identity' }, [
            el('span', { class: 'holding-name', text: holding.name }),
            el('span', { class: 'stock-code', text: `${holding.code} · ${holding.industry}` }),
          ]),
          el('span', { class: 'holding-day', id: 'event-day-label', text: holding.dayLabel }),
        ]),
        progress,
        metrics,
        wrap,
        el('div', { class: 'holding-foot' }, [
          el('p', { class: 'cf-note', text: `买入参考 ${fmtPrice(holding.buyPrice)} · 虚线为买入位置；无费用、无滑点。` }),
          state.case?.news?.pdfUrl
            ? el('a', { class: 'source-link', href: state.case.news.pdfUrl, target: '_blank', rel: 'noopener noreferrer', text: '公告原文 ↗' })
            : null,
        ]),
      ])
    );
    this.updateHoldingMetrics(state);
    this.destroyChart();
    this.chart = new KChart(wrap, main, overlay, { defaultSpan: 50, showSub: true });
    this.chart.setOverlays({ ma: false, ma60: false, boll: false, sr: false });
    this.chart.setSubChart('vol');
    this.chart.setSeries({ bars: holding.bars, indicators: {}, visibleStart: holding.bars[0].i });
    this.chart.buyIndex = holding.buyIndex;
    this.chart.setNodes([], null);
    this.chart.scrollToLatest(false);
    this.detach = attachGestures(wrap, this.chart, {});
  },

  updateHoldingMetrics(state = this.state, liveBar = null) {
    const holding = state?.holding;
    const wrap = $('event-holding-metrics');
    if (!wrap || !holding) return;
    const revealed = liveBar
      ? Math.max(0, Math.min(holding.totalDays, this.chart ? this.chart.bars.length - holding.preBars.length : holding.revealedUpTo))
      : holding.revealedUpTo;
    const price = liveBar ? Number(liveBar.c) : holding.priceNow;
    const equity = Number(holding.shares) * price;
    const floatPct = (price / holding.buyPrice - 1) * 100;
    const equityBefore = Number(holding.equityNow) - Number(holding.floatPnl);
    const pnl = equity - equityBefore;
    clearNode(wrap);
    wrap.append(
      el('div', { class: 'metric-cell' }, [el('small', { text: '当前账户' }), el('b', { text: fmtWan(equity) })]),
      el('div', { class: 'metric-cell' }, [el('small', { text: `现价 · ${fmtPct(floatPct)}` }), el('b', { class: dirClass(floatPct), text: fmtPrice(price) })]),
      el('div', { class: 'metric-cell' }, [el('small', { text: '本轮浮动盈亏' }), el('b', { class: dirClass(pnl), text: fmtMoney(pnl) })])
    );
    const label = $('event-day-label');
    if (label) label.textContent = `T+${revealed} / ${holding.totalDays}`;
    const mainSub = $('event-main-sub');
    if (mainSub && this.state?.phase === 'HOLDING') {
      mainSub.textContent = `跳过动画（当前 T+${revealed} / ${holding.totalDays}）`;
    }
    const bar = $('event-reveal-progress');
    if (bar) bar.style.width = `${(revealed / holding.totalDays) * 100}%`;
    $('event-equity').textContent = fmtWan(equity);
    const initial = Number(state.initialEquity || this.state.initialEquity);
    const cum = $('event-cum');
    cum.textContent = `累计 ${fmtPct((equity / initial - 1) * 100)}`;
    cum.className = `equity-sub ${dirClass(equity / initial - 1)}`;
  },

  destroyChart() {
    if (this.detach) this.detach();
    if (this.chart) {
      this.chart.cancelPlay();
      this.chart.destroy();
    }
    this.chart = null;
    this.detach = null;
  },

  // ------------------------------------------------------------------ 本轮复盘
  renderRoundReview(body) {
    const s = this.state;
    const review = s.roundReview;
    if (this.showHolding) {
      this.renderHolding(body, s);
      body.append(
        el('div', { class: 'dock-console review-inline-actions' }, [
          el('span', { text: '完整持仓走势（公告前 30 根 + 已揭示 20 根）' }),
          el('button', { class: 'mini-btn', type: 'button', text: '返回复盘', onclick: () => { this.showHolding = false; this.renderBody(); } }),
        ])
      );
      return;
    }
    const chosen = review.chosen;
    body.append(
      el('section', { class: 'round-result-card' }, [
        el('div', { class: 'result-top' }, [
          el('div', {}, [
            el('p', { class: 'section-kicker', text: `ROUND ${String(review.roundIndex).padStart(2, '0')} · 20 日结算` }),
            el('h2', { text: `${chosen.name} ${fmtPct(chosen.returnPct)}` }),
          ]),
          el('span', { class: `result-return ${dirClass(chosen.returnPct)}`, text: fmtMoney(chosen.pnl) }),
        ]),
        el('div', { class: 'result-metrics' }, [
          el('div', {}, [el('small', { text: '买入 / 结算' }), el('b', { text: `${fmtPrice(chosen.buyPrice)} → ${fmtPrice(chosen.settlePrice)}` })]),
          el('div', {}, [el('small', { text: '本轮收益率' }), el('b', { class: dirClass(chosen.returnPct), text: fmtPct(chosen.returnPct) })]),
          el('div', {}, [el('small', { text: '结算后账户' }), el('b', { text: fmtWan(chosen.equityAfter) })]),
        ]),
        el('p', { class: 'result-note', text: `与同窗口最佳结果相差 ${fmtPct(review.opportunityCostPct)}。最佳仅为历史事实标签，不是买前可知道的答案。` }),
      ])
    );

    const sorted = [...review.comparison].sort((a, b) => b.returnPct - a.returnPct);
    const list = el('div', { class: 'compare-list' }, sorted.map((item, index) =>
      el('div', { class: `compare-row ${item.isChosen ? 'chosen' : ''} ${item.isBest ? 'best' : ''}` }, [
        el('div', { class: 'compare-main' }, [
          el('div', { class: 'compare-name', text: item.name }),
          el('span', { class: 'compare-code', text: item.code }),
          el('div', { class: 'compare-badges' }, [
            item.role === 'subject' ? el('span', { class: 'badge subject', text: '公告主体' }) : el('span', { class: 'badge', text: '对照' }),
            item.isChosen ? el('span', { class: 'badge you', text: '你的选择' }) : null,
            item.isBest ? el('span', { class: 'badge best', text: '窗口最佳' }) : null,
            el('span', { class: 'badge rank', text: `收益第 ${index + 1}` }),
          ]),
        ]),
        el('div', { class: 'compare-prices' }, [
          el('div', { class: `compare-ret ${dirClass(item.returnPct)}`, text: fmtPct(item.returnPct) }),
          el('small', { text: `${fmtPrice(item.buyPrice)} → ${fmtPrice(item.settlePrice)}` }),
        ]),
      ])
    ));
    body.append(el('section', { class: 'panel compare-panel' }, [
      el('div', { class: 'panel-title-row' }, [
        el('h3', {}, [el('b', { text: '同窗口真实表现' })]),
        el('button', { class: 'mini-btn', type: 'button', text: '查看持仓走势', onclick: () => { this.showHolding = true; this.renderBody(); } }),
      ]),
      list,
      review.news?.pdfUrl
        ? el('p', { class: 'source-line' }, [
            el('a', { class: 'source-link', href: review.news.pdfUrl, target: '_blank', rel: 'noopener noreferrer', text: '核对公告原文 PDF ↗' }),
            el('span', { text: `行情：${review.dataAudit?.priceSource || '真实历史日线'}` }),
          ])
        : null,
    ]));

    const card = review.methodCard;
    body.append(
      el('section', { class: 'method-card' }, [
        el('p', { class: 'section-kicker', text: 'METHOD NOTE' }),
        el('h4', { text: card.name }),
        el('p', { class: 'method-row', text: card.when }),
        el('p', { class: 'method-row' }, [el('b', { text: '本窗口事实：' }), card.evidence]),
        el('p', { class: 'method-row risk', text: card.risk }),
        el('button', {
          class: `btn collect-btn ${review.collected ? 'ghost' : 'primary'}`,
          type: 'button',
          text: review.collected ? '已收入图鉴' : '收下这招 · 放进图鉴',
          disabled: review.collected,
          onclick: () => this.collect(),
        }),
      ])
    );
  },

  async collect() {
    if (this.locked) return;
    this.locked = true;
    const epoch = this.epoch || 0;
    try {
      const state = await api.collectEvent(this.gameId, { roundIndex: this.state.roundIndex });
      if ((this.epoch || 0) !== epoch) return;
      this.state = state;
      this.renderHeader();
      this.renderBody();
      this.renderDock();
      toast('已收下这招，图鉴 +1');
    } catch (err) {
      if ((this.epoch || 0) === epoch) toast(err.message || '收招失败，请重试', 'error');
    } finally {
      if ((this.epoch || 0) === epoch) this.locked = false;
    }
  },

  async next() {
    if (this.locked) return;
    this.locked = true;
    this.renderDock();
    try {
      const state = await api.nextEvent(this.gameId);
      this.locked = false;
      if (state.phase === 'FINAL_REVIEW') {
        this.state = state;
        this.renderHeader();
        openReview({
          title: '事件模式整局复盘',
          build: (container) => renderEventReview(container, state),
          onAgain: () => this.startNew(),
          onMode: () => this.leave(),
          onClose: () => this.leave(),
        });
        return;
      }
      this.applyState(state);
      $('event-scroll').scrollTop = 0;
    } catch (err) {
      this.locked = false;
      this.renderDock();
      toast(err.message || '推进失败，请重试', 'error');
    }
  },

  // ------------------------------------------------------------------ 底部操作
  onMainAction() {
    const s = this.state;
    if (!s || this.locked) return;
    if (s.phase === 'SELECTING') this.buy();
    else if (s.phase === 'HOLDING') this.skipReveal();
    else if (s.phase === 'ROUND_REVIEW') this.next();
  },

  renderDock() {
    const s = this.state;
    const btn = $('event-main-btn');
    const label = $('event-main-label');
    const sub = $('event-main-sub');
    const consoleRow = $('event-console');
    if (!s) return;
    btn.disabled = false;
    clearNode(consoleRow);

    if (s.phase === 'SELECTING') {
      const cand = s.case.candidates.find((c) => c.id === s.selectedCandidateId);
      if (this.locked) {
        btn.className = 'main-btn is-progress';
        label.textContent = '正在提交买入…';
        sub.textContent = '正在确认历史开盘价';
        btn.disabled = true;
      } else if (cand) {
        btn.className = 'main-btn buy';
        label.textContent = `全仓买入 ${cand.name}`;
        sub.textContent = `${fmtWan(s.equity)} · T+1 开盘成交 · 公告前收盘 ${fmtPrice(cand.preTrade.lastClose)}`;
      } else {
        btn.className = 'main-btn disabled';
        label.textContent = '先选择一只候选股票';
        sub.textContent = '选中后在这里全仓买入';
        btn.disabled = true;
      }
      consoleRow.append(el('span', { class: 'console-note', text: '买入后不可改选 · 第 20 个交易日收盘结算' }));
    } else if (s.phase === 'HOLDING') {
      btn.className = 'main-btn is-progress';
      label.textContent = '直接看第 20 日结果 ›';
      sub.textContent = `跳过动画（当前 ${s.holding.dayLabel}）`;
      if (this.locked) btn.disabled = true;
      const right = el('div', { class: 'console-right' }, [
        el('button', { class: 'mini-btn', type: 'button', text: this.paused ? '继续播放' : '暂停', onclick: () => this.togglePause() }),
        el('button', { class: 'mini-btn', type: 'button', text: `速度 ${SPEED_LABEL[settings.speed] || settings.speed}`, onclick: () => this.cycleSpeed() }),
      ]);
      consoleRow.append(
        el('span', { class: 'console-note', text: this.paused ? '已暂停在当前批次，可继续或直接跳过' : '逐日揭示中 · 跳过不改变收益' }),
        right
      );
    } else if (s.phase === 'ROUND_REVIEW') {
      const last = s.roundIndex >= s.totalRounds;
      if (this.locked) {
        btn.className = 'main-btn is-progress';
        label.textContent = '正在进入下一轮…';
        sub.textContent = '请稍候';
        btn.disabled = true;
      } else {
        btn.className = 'main-btn sell';
        label.textContent = last ? '查看整局复盘' : '进入下一次出手';
        sub.textContent = last ? `${s.totalRounds} 次真实事件已完成` : `第 ${s.roundIndex} 次出手已结算`;
      }
      consoleRow.append(el('span', { class: 'console-note', text: '方法卡可稍后收集 · 未收招也能继续' }));
    }
  },
};

function drawSparkline(canvas, values, ret20) {
  if (!canvas || !values || values.length < 2) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const w = canvas.clientWidth || 96;
  const h = canvas.clientHeight || 34;
  canvas.width = Math.floor(w * dpr);
  canvas.height = Math.floor(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const up = getComputedStyle(document.documentElement).getPropertyValue('--up').trim() || '#f24957';
  const down = getComputedStyle(document.documentElement).getPropertyValue('--down').trim() || '#00b578';
  ctx.strokeStyle = ret20 >= 0 ? up : down;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  values.forEach((v, i) => {
    const x = (i / (values.length - 1)) * (w - 4) + 2;
    const y = h - 3 - ((v - min) / span) * (h - 6);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}
