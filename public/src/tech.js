// 技术模式控制器：五态 FSM、顶底栏、图表联动、即时战果浮标与复盘入口
import { api, newIdempotencyKey } from './api.js';
import { KChart } from './chart.js?v=20261205-audit';
import { attachGestures } from './gestures.js';
import { el, clearNode, fmtMoney, fmtPct, fmtPrice, dirClass, clamp } from './format.js';
import {
  settings,
  saveSettings,
  toast,
  confirmDialog,
  openDrawer,
  bindSeg,
  closeDrawers,
  isDrawerOpen,
  isModalOpen,
  showView,
} from './ui.js';
import { openReview, renderTechReview } from './review.js?v=20261205-audit';

const SPEED_MS = { '1x': 240, '2x': 105, instant: 0 };
const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (id) => document.getElementById(id);

export const techGame = {
  game: null,
  fsm: 'IDLE', // IDLE | DECIDING | ANIMATING | REVIEW
  locked: false,
  ratio: 1,
  chart: null,
  detachGestures: null,
  feedbackTimer: null,

  init() {
    const wrap = $('tech-canvas-wrap');
    this.chart = new KChart(wrap, $('tech-canvas-main'), $('tech-canvas-overlay'), {
      defaultSpan: window.innerWidth >= 900 ? 75 : 42,
      onCrosshair: (bar, pos) => this.renderHud(bar, pos),
      onViewport: () => this.renderBackLatest(),
    });
    this.detachGestures = attachGestures(wrap, this.chart, {
      onInteract: () => this.dismissGestureTip(),
    });

    bindSeg('tech-overlays', {
      multi: true,
      onChange: (values) => {
        const overlays = { ma: values.includes('ma'), boll: values.includes('boll'), sr: values.includes('sr') };
        saveSettings({ overlays: Object.assign({}, settings.overlays, overlays) });
        this.chart.setOverlays(overlays);
        this.syncOverlayChips();
      },
    });
    bindSeg('tech-sub', {
      onChange: (value) => {
        saveSettings({ sub: value });
        this.chart.setSubChart(value);
        this.renderReadouts();
      },
    });

    $('tech-ratio').querySelectorAll('button').forEach((button) =>
      button.addEventListener('click', () => {
        this.ratio = parseFloat(button.dataset.value);
        this.syncRatio();
        this.renderDock();
      })
    );

    $('tech-hold').addEventListener('click', () => this.act('HOLD'));
    $('tech-main-btn').addEventListener('click', () => {
      if (this.fsm === 'ANIMATING') {
        this.chart.skipPlay();
        return;
      }
      this.act(this.game && this.game.account.shares > 0 ? 'SELL' : 'BUY');
    });
    $('tech-speed').addEventListener('click', () => {
      const order = ['1x', '2x', 'instant'];
      const next = order[(order.indexOf(settings.speed) + 1) % order.length];
      saveSettings({ speed: next });
      this.syncSpeed();
    });
    $('tech-settle').addEventListener('click', () => this.settleEarly());
    $('tech-back-latest').addEventListener('click', () => this.chart.scrollToLatest(true));
    $('btn-tech-back').addEventListener('click', () => this.leave());
    $('btn-tech-theories').addEventListener('click', () => openDrawer('drawer-theories'));
    $('btn-tech-settings').addEventListener('click', () => openDrawer('drawer-settings'));
    $('tech-canvas-wrap').addEventListener('click', () => {
      if (this.chart.playing) this.chart.skipPlay();
    });

    document.addEventListener('keydown', (event) => this.onKey(event));
    this.syncOverlayChips();
    this.syncSubChips();
    this.syncSpeed();
    this.syncRatio();
  },

  // ------------------------------------------------------------------ 生命周期
  async startNew() {
    this.epoch = (this.epoch || 0) + 1;
    try {
      const payload = await api.createGame({
        mode: settings.mode,
        feesEnabled: settings.fees,
        source: settings.source,
      });
      showView('tech');
      this.load(payload, { animatePre: true });
    } catch (err) {
      toast(err.message || '开局失败，请重试', 'error');
    }
  },

  async resume(gameId) {
    this.epoch = (this.epoch || 0) + 1;
    try {
      const payload = await api.getGame(gameId);
      showView('tech');
      if (payload.status === 'REVIEW') {
        this.game = payload;
        this.openReview(payload);
        return;
      }
      this.load(payload, { animatePre: false });
    } catch (err) {
      toast(err.message || '恢复对局失败', 'error');
    }
  },

  leave() {
    this.epoch = (this.epoch || 0) + 1;
    this.chart.cancelPlay();
    this.fsm = 'IDLE';
    showView('home');
    if (this.onLeave) this.onLeave();
  },

  load(payload, { animatePre }) {
    this.game = payload;
    this.fsm = 'DECIDING';
    this.locked = false;
    this.ratio = settings.op === 'batch' ? this.ratio : 1;
    this.syncRatio();
    this.chart.setSeries({ bars: [], indicators: {}, visibleStart: payload.visibleStart });
    this.chart.setOverlays({
      ma: settings.overlays.ma,
      ma60: settings.overlays.ma60,
      boll: settings.overlays.boll,
      sr: settings.overlays.sr,
    });
    this.chart.setSubChart(settings.sub);
    this.chart.setMarkers([]);
    this.chart.setCostLine(null);
    this.chart.setNodes(payload.nodes, payload.nodes.length ? payload.nodes[payload.nodes.length - 1].barIndex : null);
    this.chart.setLevels(payload.supportResistance);
    this.renderAll();

    if (animatePre) {
      this.fsm = 'ANIMATING';
      this.locked = true;
      this.renderDock();
      this.chart.playBars(payload.bars, payload.indicators, {
        speedMs: reduceMotion() ? 0 : 9,
        onBar: () => this.renderReadouts(),
        onDone: () => {
          this.fsm = 'DECIDING';
          this.locked = false;
          this.chart.scrollToLatest(false);
          this.renderAll();
          this.showGestureTip();
        },
      });
    } else {
      this.chart.setSeries({
        bars: payload.bars,
        indicators: payload.indicators,
        visibleStart: payload.visibleStart,
      });
      this.chart.setLevels(payload.supportResistance);
      this.chart.scrollToLatest(false);
      this.renderAll();
    }
  },

  // ------------------------------------------------------------------ 动作
  async act(action) {
    if (this.fsm !== 'DECIDING' || this.locked || !this.game) return;
    const acc = this.game.account;
    if (action === 'BUY' && !acc.buyPreview.affordable) {
      toast(acc.buyPreview.reason || '现金不足 1 手', 'error');
      return;
    }
    if (action === 'SELL' && acc.shares <= 0) {
      toast('当前空仓，无法卖出', 'error');
      return;
    }
    const ratio = action === 'HOLD' ? 1 : settings.op === 'batch' ? this.ratio : 1;
    const epoch = this.epoch || 0;
    const gameId = this.game.gameId;
    this.locked = true;
    this.fsm = 'ANIMATING';
    this.renderDock();
    try {
      const resp = await api.decision(gameId, {
        nodeIndex: this.game.nodeIndex,
        action,
        ratio,
        idempotencyKey: newIdempotencyKey(),
      });
      if ((this.epoch || 0) !== epoch || !this.game || this.game.gameId !== gameId) return;
      this.applyResponse(resp, action);
    } catch (err) {
      if ((this.epoch || 0) !== epoch) return;
      this.fsm = 'DECIDING';
      this.locked = false;
      this.renderDock();
      toast(err.message || '提交失败，请重试', 'error');
    }
  },

  applyResponse(resp, action) {
    const g = this.game;
    g.nodeIndex = resp.nodeIndex;
    g.cursor = resp.cursor;
    g.account = resp.account;
    g.decisions = resp.decisions;
    g.equityPoints = resp.equityPoints;
    g.nodes = resp.nodes;
    g.env = resp.env;
    g.analysis = resp.analysis || g.analysis;
    if (resp.fundamentals !== undefined) g.fundamentals = resp.fundamentals;
    g.supportResistance = resp.supportResistance;
    g.liveSignals = resp.liveSignals;
    this.renderHeader();
    this.renderProgress();
    this.renderLog();
    this.chart.setMarkers(this.markersFromDecisions());
    this.chart.setCostLine(resp.account.shares > 0 ? resp.account.avgCost : null);
    this.chart.setNodes(resp.nodes, null);

    const speed = reduceMotion() ? 0 : SPEED_MS[settings.speed] ?? 240;
    const finish = () => {
      this.fsm = resp.status === 'SETTLED' ? 'REVIEW' : 'DECIDING';
      this.locked = false;
      this.chart.setLevels(resp.supportResistance);
      const settled = resp.status === 'SETTLED';
      this.chart.setNodes(resp.nodes, settled || !resp.nodes.length ? null : resp.nodes[resp.nodes.length - 1].barIndex);
      this.renderAll();
      this.showFeedback(resp.segmentFeedback);
      if (resp.drawdownAlert) this.showDrawdown(resp.drawdownAlert);
      if (resp.review) this.openReview(resp.review);
    };

    const onBar = (bar, index, total) => {
      const live = resp.account.cash + resp.account.shares * bar.c;
      this.renderAccount(live);
      const bar2 = $('tech-main-progress').firstElementChild;
      if (bar2) bar2.style.width = `${((index + 1) / total) * 100}%`;
    };

    this.renderDock();
    if (speed === 0) {
      this.chart.appendSeries(resp.segmentBars, resp.segmentIndicators);
      this.chart.scrollToLatest(false);
      this.chart.render();
      onBar(resp.segmentBars[resp.segmentBars.length - 1], resp.segmentBars.length - 1, resp.segmentBars.length);
      finish();
      return;
    }
    this.chart.playBars(resp.segmentBars, resp.segmentIndicators, { speedMs: speed, onBar, onDone: finish });
  },

  async settleEarly() {
    if (this.fsm !== 'DECIDING' || !this.game || this.game.nodeIndex < 2) return;
    const ok = await confirmDialog({
      title: '提前结算？',
      text: `将按当前节点（第 ${this.game.nodeIndex} 个节点）收盘价立即平仓并进入复盘；未走完的走势会在复盘中揭晓。`,
      confirmText: '提前结算',
      cancelText: '继续本局',
    });
    if (!ok) return;
    this.locked = true;
    try {
      const resp = await api.settle(this.game.gameId, { nodeIndex: this.game.nodeIndex });
      this.fsm = 'REVIEW';
      this.locked = false;
      this.openReview(resp.review);
    } catch (err) {
      this.locked = false;
      toast(err.message || '结算失败，请重试', 'error');
    }
  },

  openReview(payload) {
    this.fsm = 'REVIEW';
    openReview({
      title: '技术模式复盘',
      build: (container) => renderTechReview(container, payload),
      onAgain: () => this.startNew(),
      onMode: () => this.leave(),
      onClose: () => this.leave(),
    });
  },

  // ------------------------------------------------------------------ 渲染
  renderAll() {
    this.renderHeader();
    this.renderAccount();
    this.renderProgress();
    this.renderDock();
    this.renderEnv();
    this.renderSignals();
    this.renderLog();
    this.renderReadouts();
    this.renderBackLatest();
    this.chart.setMarkers(this.markersFromDecisions());
    const acc = this.game.account;
    this.chart.setCostLine(acc.shares > 0 ? acc.avgCost : null);
  },

  renderHeader() {
    const g = this.game;
    $('tech-node-badge').textContent = `节点 ${clamp(g.nodeIndex, 1, g.totalNodes)}/${g.totalNodes}`;
    $('tech-alias').textContent = `${g.stockAlias} · ${g.mode === 'blind' ? '盲测' : '标准'}`;
    $('tech-alias').title = $('tech-alias').textContent;
  },

  renderAccount(equityOverride) {
    const acc = this.game.account;
    const equity = equityOverride !== undefined ? equityOverride : acc.equity;
    const ret = (equity / this.game.rules.initialCash - 1) * 100;
    $('tech-equity').textContent = fmtMoney(equity);
    const sub = $('tech-equity-sub');
    sub.textContent = `收益率 ${fmtPct(ret)}${acc.shares > 0 ? ` · 持仓 ${acc.shares}股` : ' · 空仓'}`;
    sub.className = `equity-sub ${dirClass(ret)}`;
  },

  renderProgress() {
    const g = this.game;
    const wrap = $('tech-progress');
    clearNode(wrap);
    const byNode = new Map(g.decisions.map((d) => [d.nodeIndex, d]));
    for (let k = 1; k <= g.totalNodes; k++) {
      const dec = byNode.get(k);
      let cls = '';
      if (dec) cls = dec.action === 'BUY' ? 'buy' : dec.action === 'SELL' ? 'sell' : 'hold';
      else if (k === g.nodeIndex && this.fsm === 'DECIDING') cls = 'current';
      wrap.append(el('i', { class: cls, title: `节点 ${k}` }));
    }
  },

  renderDock() {
    const g = this.game;
    if (!g) return;
    const acc = g.account;
    const btn = $('tech-main-btn');
    const label = $('tech-main-label');
    const sub = $('tech-main-sub');
    const progress = $('tech-main-progress');
    const hold = $('tech-hold');
    const holdLabel = $('tech-hold-label');
    const holdSub = $('tech-hold-sub');
    const remaining = Math.max(0, g.totalNodes - g.nodeIndex + 1);
    $('tech-rules').textContent = `A股 ±10% · 剩 ${remaining} 次决策`;
    $('tech-settle').disabled = this.fsm !== 'DECIDING' || g.nodeIndex < 2;
    const batch = settings.op === 'batch';
    $('tech-ratio').hidden = !batch;
    $('tech-ratio-row').hidden = !batch;

    if (this.fsm === 'ANIMATING') {
      btn.className = 'main-btn progress';
      label.textContent = '本段播放中 · 点击快进';
      sub.textContent = '动画结束后自动停在下一节点';
      progress.hidden = false;
      progress.firstElementChild.style.width = '0%';
      hold.disabled = true;
      return;
    }
    progress.hidden = true;
    hold.disabled = false;

    if (acc.shares > 0) {
      btn.className = 'main-btn sell';
      const preview = acc.sellPreview;
      const ratio = settings.op === 'batch' ? this.ratio : 1;
      if (ratio < 1 && preview && preview.shares > 0) {
        label.textContent = `卖出 ${Math.round(ratio * 100)}%`;
        sub.textContent = `卖 ${preview.shares / 100} 手${preview.clearsPosition ? '（清仓）' : ''} · ${fmtMoney(preview.netIn)}`;
      } else {
        label.textContent = '全仓卖出';
        sub.textContent = `浮盈 ${fmtMoney(acc.floatPnl)}（${fmtPct(acc.floatPct)}）`;
      }
      holdLabel.textContent = '继续持有';
      holdSub.textContent = '持仓不变 · 直接看下一段';
    } else {
      const preview = acc.buyPreview;
      if (preview && preview.affordable) {
        btn.className = 'main-btn buy';
        const ratio = settings.op === 'batch' ? this.ratio : 1;
        label.textContent = ratio < 1 ? `买入 ${Math.round(ratio * 100)}%` : '全仓买入';
        sub.textContent = `约 ${preview.lots} 手 · ${fmtMoney(preview.total)}`;
      } else {
        btn.className = 'main-btn disabled';
        label.textContent = '全仓买入';
        sub.textContent = (preview && preview.reason) || '现金不足 1 手';
      }
      holdLabel.textContent = '继续观望';
      holdSub.textContent = '本次不买入 · 直接看下一段';
    }
  },

  renderEnv() {
    const env = this.game.env;
    const wrap = $('tech-env');
    clearNode(wrap);
    if (!env) return;
    const weather = env.weather;
    const facts = [
      env.market.available ? `大盘 ${env.market.label}` : null,
      env.sector.available ? `板块 ${env.sector.label}` : null,
      `量能 ${env.liquidity.label}`,
      `波动 ${env.volatility.label}`,
      env.eventRisk && env.eventRisk.gaps10 > 0 ? `跳空 ${env.eventRisk.gaps10} 次` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    wrap.append(
      el('div', { class: 'env-line', title: weather.hint }, [
        el('span', { class: `weather-dot ${weather.code}` }),
        el('b', { text: weather.label }),
        el('span', { class: 'env-facts', text: facts }),
        el('span', { class: 'env-tail', text: `顺风 ${env.tailwind >= 0 ? '+' : ''}${env.tailwind.toFixed(2)}` }),
      ])
    );

    const analysis = this.game.analysis;
    if (analysis && this.game.mode !== 'blind') {
      const trend = analysis.trend || {};
      const pattern = analysis.pattern ? analysis.pattern.label : '—';
      wrap.append(
        el('div', { class: 'env-line', title: analysis.disclaimer }, [
          el('b', { text: '技术面' }),
          el('span', {
            class: 'env-facts',
            text: `日线${trend.daily ? trend.daily.label : '—'} · 周线${trend.weekly ? trend.weekly.label : '—'} · ADX ${trend.adx && trend.adx.value !== null ? trend.adx.value : '—'} · 量比 ${analysis.volume ? analysis.volume.ratio : '—'} · ${pattern}`,
          }),
        ])
      );
    }

    const f = this.game.fundamentals;
    if (f) {
      wrap.append(
        el('div', { class: 'env-line', title: f.caveat }, [
          el('b', { text: '模拟基本面' }),
          el('span', {
            class: 'env-facts',
            text: `${f.industry} · 营收${f.trendLabel} · 净利率 ${f.netMarginPct}% · ROE ${f.roePct}% · PE ${f.pe} · PB ${f.pb}`,
          }),
        ])
      );
    }
  },

  renderSignals() {
    const wrap = $('tech-signals');
    clearNode(wrap);
    const g = this.game;
    if (g.mode === 'blind') {
      const bar = g.bars[g.bars.length - 1];
      const prev = g.bars.length > 1 ? g.bars[g.bars.length - 2] : bar;
      const chg = ((bar.c - prev.c) / prev.c) * 100;
      wrap.append(
        el('div', { class: 'signal-line' }, [
          el('span', { class: 'signal-dot neutral' }),
          el('span', { class: 'signal-text', text: `现价 ${fmtPrice(bar.c)} · ${fmtPct(chg)}（盲测模式不显示提示）` }),
        ])
      );
      return;
    }
    const signals = g.liveSignals || [];
    const primary = signals[0];
    const rest = signals.slice(1);
    wrap.append(
      el('div', { class: 'signal-line' }, [
        el('span', { class: `signal-dot ${primary ? primary.level : 'neutral'}` }),
        el('span', { class: 'signal-text', title: signals.map((s) => s.text).join('；'), text: primary ? primary.text : '暂无显著技术信号' }),
        rest.length
          ? el('span', { class: 'signal-more', title: rest.map((s) => s.text).join('；'), text: `+${rest.length}` })
          : null,
        el('button', {
          class: 'principle-btn',
          type: 'button',
          text: '原理',
          onclick: () => openDrawer('drawer-theories', { focus: primary ? primary.theoryId : undefined }),
        }),
      ])
    );
  },

  renderLog() {
    const list = $('tech-log');
    clearNode(list);
    (this.game.decisions || []).forEach((dec) => {
      const actionText = dec.action === 'BUY' ? '买入' : dec.action === 'SELL' ? '卖出' : '观望/持有';
      list.append(
        el('li', {}, [
          el('b', { text: `节点${dec.nodeIndex}` }),
          el('span', { text: `${actionText}${dec.ratio ? ` ${Math.round(dec.ratio * 100)}%` : ''}` }),
          el('span', { class: 'num', text: dec.shares ? `${dec.shares}股 @${fmtPrice(dec.dealPrice)}` : fmtPrice(dec.refPrice) }),
        ])
      );
    });
  },

  renderReadouts() {
    const pos = this.chart.cross !== null && this.chart.cross !== undefined ? this.chart.cross : this.chart.bars.length - 1;
    if (pos < 0 || !this.chart.bars.length) return;
    $('tech-ma-readout').textContent = this.chart.maReadout(pos);
    $('tech-sub-readout').textContent = this.chart.readout(pos);
  },

  renderHud(bar, pos) {
    const hud = $('tech-hud');
    if (!bar) {
      hud.hidden = true;
      this.renderReadouts();
      return;
    }
    const prev = this.chart.bars[pos - 1];
    const chg = prev ? ((bar.c - prev.c) / prev.c) * 100 : 0;
    hud.innerHTML = '';
    hud.append(
      el('div', { class: 'row' }, [
        el('b', { text: bar.d }),
        el('span', { text: `开 ${fmtPrice(bar.o)}` }),
        el('span', { text: `高 ${fmtPrice(bar.h)}` }),
        el('span', { text: `低 ${fmtPrice(bar.l)}` }),
        el('span', { class: dirClass(chg), text: `收 ${fmtPrice(bar.c)}（${fmtPct(chg)}）` }),
        el('span', { text: `量 ${bar.v}` }),
      ])
    );
    const L = this.chart.layout();
    const x = this.chart.xOf(pos, L);
    hud.classList.toggle('right', x > L.W / 2);
    hud.hidden = false;
    $('tech-ma-readout').textContent = this.chart.maReadout(pos);
    $('tech-sub-readout').textContent = this.chart.readout(pos);
  },

  renderBackLatest() {
    const btn = $('tech-back-latest');
    if (!this.chart || !this.chart.bars.length) {
      btn.hidden = true;
      return;
    }
    btn.hidden = this.chart.isAtLatest();
  },

  markersFromDecisions() {
    return (this.game.decisions || [])
      .filter((d) => d.action === 'BUY' || d.action === 'SELL')
      .map((d) => ({ barIndex: d.barIndex, type: d.action === 'BUY' ? 'B' : 'S' }));
  },

  // ------------------------------------------------------------------ 浮标与提示
  showFeedback(feedback) {
    if (!feedback) return;
    const node = $('tech-feedback');
    node.className = `feedback-float ${feedback.mood || 'neutral'}`;
    node.textContent = feedback.text;
    node.hidden = false;
    clearTimeout(this.feedbackTimer);
    this.feedbackTimer = setTimeout(() => {
      node.hidden = true;
    }, 1800);
  },

  showDrawdown(alert) {
    const node = $('tech-drawdown');
    node.className = `drawdown-capsule ${alert.level === 'danger' ? 'danger' : ''}`;
    node.textContent = alert.message;
    node.hidden = false;
    setTimeout(() => {
      node.hidden = true;
    }, 4500);
  },

  showGestureTip() {
    if (settings.gestureTipSeen) return;
    const tip = $('tech-gesture-tip');
    tip.hidden = false;
  },

  dismissGestureTip() {
    const tip = $('tech-gesture-tip');
    if (tip.hidden) return;
    tip.hidden = true;
    saveSettings({ gestureTipSeen: true });
  },

  // ------------------------------------------------------------------ 同步
  syncOverlayChips() {
    const values = Object.entries(settings.overlays)
      .filter(([, on]) => on)
      .map(([key]) => key);
    $('tech-overlays')
      .querySelectorAll('button')
      .forEach((b) => b.classList.toggle('on', values.includes(b.dataset.value)));
    if (this.chart) {
      this.chart.setOverlays({
        ma: settings.overlays.ma,
        ma60: settings.overlays.ma60,
        boll: settings.overlays.boll,
        sr: settings.overlays.sr,
      });
    }
  },

  syncSubChips() {
    $('tech-sub')
      .querySelectorAll('button')
      .forEach((b) => b.classList.toggle('on', b.dataset.value === settings.sub));
    if (this.chart) this.chart.setSubChart(settings.sub);
  },

  syncSpeed() {
    $('tech-speed').textContent = settings.speed === 'instant' ? '瞬移' : settings.speed;
  },

  syncRatio() {
    $('tech-ratio')
      .querySelectorAll('button')
      .forEach((b) => b.classList.toggle('on', parseFloat(b.dataset.value) === this.ratio));
  },

  applySettingsChange() {
    this.syncOverlayChips();
    this.syncSubChips();
    this.syncSpeed();
    if (this.chart) this.chart.refreshTheme();
    if (this.game) {
      this.renderDock();
      this.renderSignals();
      this.renderReadouts();
    }
  },

  // ------------------------------------------------------------------ 桌面快捷键
  onKey(event) {
    if (document.documentElement.dataset.view !== 'tech') return;
    if (isDrawerOpen() || isModalOpen()) {
      if (event.key === 'Escape') closeDrawers();
      return;
    }
    const key = event.key;
    if (key === 'b' || key === 'B') this.act('BUY');
    else if (key === 's' || key === 'S') this.act('SELL');
    else if (key === ' ') {
      event.preventDefault();
      if (this.fsm === 'ANIMATING') this.chart.skipPlay();
      else this.act('HOLD');
    } else if (key === 'q' || key === 'Q') this.setRatio(0.25);
    else if (key === 'w' || key === 'W') this.setRatio(0.5);
    else if (key === 'e' || key === 'E') this.setRatio(1);
    else if (['1', '2', '3', '4'].includes(key)) {
      const map = { 1: 'vol', 2: 'macd', 3: 'rsi', 4: 'kdj' };
      saveSettings({ sub: map[key] });
      this.syncSubChips();
      this.renderReadouts();
    } else if (key === 'm' || key === 'M') {
      saveSettings({ overlays: Object.assign({}, settings.overlays, { ma: !settings.overlays.ma }) });
      this.syncOverlayChips();
    } else if (key === 'ArrowLeft') this.chart.panBy(-4);
    else if (key === 'ArrowRight') this.chart.panBy(4);
    else if (key === '+' || key === '=') this.chart.setSpan(this.chart.span * 0.88);
    else if (key === '-') this.chart.setSpan(this.chart.span * 1.14);
    else if (key === 'Escape') closeDrawers();
  },

  setRatio(value) {
    if (settings.op !== 'batch') return;
    this.ratio = value;
    this.syncRatio();
    this.renderDock();
  },
};
