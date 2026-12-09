// 双层 Canvas 2D 渲染器：K 线主图 + 副图（VOL/MACD/RSI/KDJ）+ 动态覆盖层
// 主画布绘制静态层（网格、K 线、指标、支撑阻力、成本线、B/S 气泡、副图），
// 覆盖层只画动态内容（十字星、节点脉冲），保证拖拽十字星时保持流畅。
import { clamp } from './format.js';

const DPR_CAP = 3;
const css = (name, fallback) => {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
};
const ease = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const px = (v) => Math.floor(v) + 0.5;

const MA_COLORS = { ma5: '#f59e0b', ma20: '#38bdf8', ma60: '#a78bfa' };

export class KChart {
  constructor(wrap, mainCanvas, overlayCanvas, opts = {}) {
    this.wrap = wrap;
    this.mainCanvas = mainCanvas;
    this.overlayCanvas = overlayCanvas;
    this.opts = Object.assign(
      { showSub: true, showTimeAxis: true, defaultSpan: 42, onCrosshair: null, onViewport: null, priceDigits: 2 },
      opts
    );
    this.bars = [];
    this.ind = {};
    this.firstIndex = 0;
    this.levels = { supports: [], resistances: [] };
    this.costLine = null;
    this.markers = [];
    this.nodes = [];
    this.currentNode = null;
    this.stages = [];
    this.anchors = [];
    this.futureFrom = null;
    this.buyIndex = null;
    this.overlays = { ma: true, ma60: false, boll: false, sr: true };
    this.sub = 'vol';
    this.span = this.opts.defaultSpan;
    this.from = 0;
    this.cross = null;
    this.grow = null;
    this.playToken = null;
    this.playSkip = false;
    this.frame = null;
    this.theme = this.readTheme();
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(wrap);
    this.resize();
  }

  readTheme() {
    return {
      up: css('--up', '#f24957'),
      down: css('--down', '#00b578'),
      text: css('--text', '#e6edf7'),
      muted: css('--muted', '#8e9eb7'),
      soft: css('--soft', '#64748b'),
      grid: css('--grid', 'rgba(148,163,184,0.08)'),
      line: css('--line', 'rgba(148,163,184,0.16)'),
      amber: css('--amber', '#f59e0b'),
      gold: css('--gold', '#facc15'),
      info: css('--info', '#38bdf8'),
      canvas: css('--canvas', '#0b101a'),
    };
  }

  refreshTheme() {
    this.theme = this.readTheme();
    this.render();
  }

  resize() {
    const rect = this.wrap.getBoundingClientRect();
    this.W = Math.max(160, Math.floor(rect.width));
    this.H = Math.max(140, Math.floor(rect.height));
    this.dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    for (const canvas of [this.mainCanvas, this.overlayCanvas]) {
      canvas.width = Math.floor(this.W * this.dpr);
      canvas.height = Math.floor(this.H * this.dpr);
    }
    this.render();
  }

  destroy() {
    this.observer.disconnect();
    this.playToken = null;
    if (this.frame) cancelAnimationFrame(this.frame);
  }

  // ------------------------------------------------------------------ 数据
  setSeries({ bars, indicators, visibleStart }) {
    this.bars = (bars || []).slice();
    this.ind = indicators || {};
    this.firstIndex = visibleStart !== undefined ? visibleStart : this.bars.length ? this.bars[0].i : 0;
    this.from = Math.max(0, this.bars.length - this.span);
    this.cross = null;
    this.grow = null;
    this.clampFrom();
    this.render();
  }

  appendSeries(bars, indicators) {
    if (!bars || !bars.length) return;
    this.bars.push(...bars);
    const added = bars.length;
    for (const key of Object.keys(indicators || {})) {
      if (!Array.isArray(this.ind[key])) this.ind[key] = new Array(this.bars.length - added).fill(null);
      this.ind[key].push(...indicators[key]);
    }
    for (const key of Object.keys(this.ind)) {
      const arr = this.ind[key];
      if (!Array.isArray(arr)) continue;
      while (arr.length < this.bars.length) arr.push(null);
      if (arr.length > this.bars.length) arr.length = this.bars.length;
    }
  }

  setLevels(levels) {
    this.levels = levels || { supports: [], resistances: [] };
  }

  setCostLine(price) {
    this.costLine = Number.isFinite(+price) && +price > 0 ? +price : null;
  }

  setMarkers(markers) {
    this.markers = markers || [];
  }

  setNodes(nodes, currentBarIndex) {
    this.nodes = nodes || [];
    this.currentNode = currentBarIndex === undefined ? null : currentBarIndex;
  }

  setReviewExtras({ stages, anchors, futureFrom }) {
    this.stages = stages || [];
    this.anchors = anchors || [];
    this.futureFrom = futureFrom === undefined ? null : futureFrom;
  }

  setOverlays(overlays) {
    this.overlays = Object.assign({}, this.overlays, overlays);
    this.render();
  }

  setSubChart(sub) {
    this.sub = sub;
    this.render();
  }

  posOf(barIndex) {
    return barIndex - this.firstIndex;
  }

  barAt(pos) {
    return this.bars[clamp(pos, 0, this.bars.length - 1)];
  }

  // ------------------------------------------------------------------ 视口
  clampFrom() {
    const max = Math.max(0, this.bars.length - this.span);
    this.from = clamp(this.from, 0, max);
  }

  setSpan(span, anchorPos) {
    const next = clamp(span, 16, Math.max(24, Math.min(160, this.bars.length)));
    const anchor = anchorPos === undefined ? this.from + this.span / 2 : anchorPos;
    const ratio = this.span > 0 ? (anchor - this.from) / this.span : 0.5;
    this.span = next;
    this.from = anchor - ratio * next;
    this.clampFrom();
    this.render();
    this.opts.onViewport && this.opts.onViewport(this);
  }

  panBy(deltaBars) {
    this.from += deltaBars;
    this.clampFrom();
    this.render();
    this.opts.onViewport && this.opts.onViewport(this);
  }

  scrollToLatest(animated = true) {
    const target = Math.max(0, this.bars.length - this.span);
    if (!animated || Math.abs(target - this.from) < 0.01) {
      this.from = target;
      this.clampFrom();
      this.render();
      this.opts.onViewport && this.opts.onViewport(this);
      return;
    }
    const start = this.from;
    const t0 = performance.now();
    const dur = 260;
    const step = (now) => {
      const t = ease((now - t0) / dur);
      this.from = start + (target - start) * t;
      this.clampFrom();
      this.render();
      if (t < 1) requestAnimationFrame(step);
      else this.opts.onViewport && this.opts.onViewport(this);
    };
    requestAnimationFrame(step);
  }

  isAtLatest() {
    return this.from >= this.bars.length - this.span - 2;
  }

  focusBar(barIndex) {
    const pos = this.posOf(barIndex);
    this.from = clamp(pos - this.span / 2, 0, Math.max(0, this.bars.length - this.span));
    this.render();
    this.opts.onViewport && this.opts.onViewport(this);
  }

  // ------------------------------------------------------------------ 布局
  layout() {
    const { W, H } = this;
    const padL = 4;
    const padR = 52;
    const padT = 6;
    const timeH = this.opts.showTimeAxis ? 18 : 0;
    const plotW = W - padL - padR;
    const usable = H - padT - timeH;
    const subH = this.opts.showSub ? Math.max(38, Math.round(usable * 0.28)) : 0;
    const mainH = usable - subH - (subH ? 8 : 0);
    return {
      padL, padR, padT, plotW, W, H,
      mainTop: padT, mainH,
      subTop: padT + mainH + (subH ? 8 : 0), subH,
      timeTop: H - timeH, timeH,
      barW: plotW / this.span,
    };
  }

  visibleRange() {
    const last = this.bars.length - 1;
    const p0 = clamp(Math.floor(this.from), 0, Math.max(0, last));
    const p1 = clamp(Math.ceil(this.from + this.span), 0, Math.max(0, last));
    return { p0, p1 };
  }

  xOf(pos, L = this.layout()) {
    return L.padL + (pos - this.from + 0.5) * L.barW;
  }

  posFromX(x) {
    const L = this.layout();
    const pos = Math.round(this.from + (x - L.padL) / L.barW - 0.5);
    return clamp(pos, 0, Math.max(0, this.bars.length - 1));
  }

  priceRange(L, p0, p1) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let p = p0; p <= p1; p++) {
      const b = this.bars[p];
      if (!b) continue;
      lo = Math.min(lo, b.l);
      hi = Math.max(hi, b.h);
      if (this.overlays.ma) {
        for (const key of ['ma5', 'ma20']) {
          const v = this.ind[key] && this.ind[key][p];
          if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
        }
      }
      if (this.overlays.ma60) {
        const v = this.ind.ma60 && this.ind.ma60[p];
        if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      }
      if (this.overlays.boll) {
        for (const key of ['bollUp', 'bollLow']) {
          const v = this.ind[key] && this.ind[key][p];
          if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
        }
      }
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { lo: 0, hi: 1 };
    const pad = (hi - lo) * 0.1 || Math.abs(hi) * 0.02 || 1;
    return { lo: lo - pad, hi: hi + pad };
  }

  yOf(price, range, L) {
    return L.mainTop + ((range.hi - price) / (range.hi - range.lo)) * L.mainH;
  }

  // ------------------------------------------------------------------ 渲染
  render() {
    if (!this.W) return;
    const currentDpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    if (currentDpr !== this.dpr) {
      this.resize();
      return;
    }
    const ctx = this.mainCanvas.getContext('2d');
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    this.drawMain(ctx);
    this.renderOverlay();
    this.scheduleFrame();
  }

  scheduleFrame() {
    if (this.frame) return;
    this.frame = requestAnimationFrame((now) => {
      this.frame = null;
      const growing = this.grow && now - this.grow.t0 < this.grow.dur + 40;
      if (growing) {
        const ctx = this.mainCanvas.getContext('2d');
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        ctx.clearRect(0, 0, this.W, this.H);
        this.drawMain(ctx);
      }
      this.renderOverlay();
      if (growing || this.currentNode !== null) this.scheduleFrame();
    });
  }

  drawMain(ctx) {
    const L = this.layout();
    if (!this.bars.length) {
      ctx.fillStyle = this.theme.soft;
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('暂无行情数据', L.W / 2, L.H / 2);
      return;
    }
    const { p0, p1 } = this.visibleRange();
    const range = this.priceRange(L, p0, p1);
    this.range = range;

    this.drawGrid(ctx, L, range, p0, p1);
    this.drawStageBands(ctx, L, p0, p1);
    this.drawFutureShade(ctx, L, p0, p1);
    if (this.overlays.boll) this.drawBoll(ctx, L, range, p0, p1);
    if (this.overlays.sr) this.drawLevels(ctx, L, range);
    this.drawCostLine(ctx, L, range);
    if (this.overlays.ma) this.drawMa(ctx, L, range, p0, p1, ['ma5', 'ma20']);
    if (this.overlays.ma60) this.drawMa(ctx, L, range, p0, p1, ['ma60']);
    this.drawCandles(ctx, L, range, p0, p1);
    this.drawBuyMarker(ctx, L, range);
    this.drawMarkers(ctx, L, range, p0, p1);
    this.drawAnchors(ctx, L, range, p0, p1);
    if (this.opts.showSub) this.drawSub(ctx, L, p0, p1);
    this.drawTimeAxis(ctx, L, p0, p1);
  }

  drawGrid(ctx, L, range, p0, p1) {
    ctx.strokeStyle = this.theme.grid;
    ctx.lineWidth = 1;
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.fillStyle = this.theme.soft;
    ctx.textAlign = 'left';
    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      const y = px(L.mainTop + (L.mainH / steps) * i);
      ctx.beginPath();
      ctx.moveTo(L.padL, y);
      ctx.lineTo(L.W - L.padR, y);
      ctx.stroke();
      const price = range.hi - ((range.hi - range.lo) / steps) * i;
      ctx.fillText(price.toFixed(this.opts.priceDigits), L.W - L.padR + 4, y + 3);
    }
    if (this.opts.showSub) {
      const y = px(L.subTop + L.subH);
      ctx.beginPath();
      ctx.moveTo(L.padL, y);
      ctx.lineTo(L.W - L.padR, y);
      ctx.stroke();
    }
    const step = Math.max(1, Math.round(this.span / 6));
    for (let p = p0; p <= p1; p += step) {
      const x = px(this.xOf(p, L));
      ctx.beginPath();
      ctx.moveTo(x, L.mainTop);
      ctx.lineTo(x, L.mainTop + L.mainH);
      ctx.stroke();
    }
  }

  drawStageBands(ctx, L, p0, p1) {
    if (!this.stages.length) return;
    const palette = ['rgba(56,189,248,0.10)', 'rgba(245,158,11,0.10)', 'rgba(167,139,250,0.10)', 'rgba(0,181,120,0.10)'];
    this.stages.forEach((stage, idx) => {
      const a = this.posOf(stage.from);
      const b = this.posOf(stage.to);
      if (b < p0 || a > p1) return;
      const x0 = Math.max(L.padL, this.xOf(a, L) - L.barW / 2);
      const x1 = Math.min(L.W - L.padR, this.xOf(b, L) + L.barW / 2);
      ctx.fillStyle = palette[idx % palette.length];
      ctx.fillRect(x0, L.mainTop, Math.max(1, x1 - x0), L.mainH);
      ctx.fillStyle = this.theme.muted;
      ctx.font = '10px sans-serif';
      ctx.textAlign = 'left';
      const label = stage.label;
      if (x1 - x0 > ctx.measureText(label).width + 6) {
        ctx.fillText(label, x0 + 4, L.mainTop + 12);
      }
    });
  }

  drawFutureShade(ctx, L, p0, p1) {
    if (this.futureFrom === null || this.futureFrom === undefined) return;
    const pos = this.posOf(this.futureFrom);
    if (pos < p0 - 1 || pos > p1 + 1) return;
    const x = px(this.xOf(pos, L));
    ctx.save();
    ctx.fillStyle = 'rgba(148,163,184,0.10)';
    ctx.fillRect(x, L.mainTop, L.W - L.padR - x, L.mainH + (L.subH ? L.subH + 8 : 0));
    ctx.strokeStyle = this.theme.amber;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x, L.mainTop);
    ctx.lineTo(x, L.mainTop + L.mainH);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = this.theme.amber;
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('提前结算', x + 4, L.mainTop + L.mainH - 6);
  }

  drawBoll(ctx, L, range, p0, p1) {
    const up = this.ind.bollUp;
    const mid = this.ind.bollMid;
    const low = this.ind.bollLow;
    if (!up || !mid || !low) return;
    ctx.save();
    ctx.beginPath();
    let started = false;
    for (let p = p0; p <= p1; p++) {
      const v = up[p];
      if (!Number.isFinite(v)) { started = false; continue; }
      const x = this.xOf(p, L);
      const y = this.yOf(v, range, L);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    for (let p = p1; p >= p0; p--) {
      const v = low[p];
      if (!Number.isFinite(v)) continue;
      ctx.lineTo(this.xOf(p, L), this.yOf(v, range, L));
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(56,189,248,0.07)';
    ctx.fill();
    ctx.restore();
    this.polyline(ctx, L, range, mid, p0, p1, this.theme.muted, 1);
    this.polyline(ctx, L, range, up, p0, p1, 'rgba(56,189,248,0.75)', 1);
    this.polyline(ctx, L, range, low, p0, p1, 'rgba(56,189,248,0.75)', 1);
  }

  drawMa(ctx, L, range, p0, p1, keys) {
    for (const key of keys) {
      const values = this.ind[key];
      if (!values) continue;
      this.polyline(ctx, L, range, values, p0, p1, MA_COLORS[key], 1.4);
    }
  }

  polyline(ctx, L, range, values, p0, p1, color, width) {
    if (!values) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    let started = false;
    for (let p = p0; p <= p1; p++) {
      const v = values[p];
      if (!Number.isFinite(v)) { started = false; continue; }
      const x = this.xOf(p, L);
      const y = this.yOf(v, range, L);
      if (!Number.isFinite(y)) { started = false; continue; }
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  drawLevels(ctx, L, range) {
    const draw = (level, kind) => {
      const y = this.yOf(level.price, range, L);
      if (!Number.isFinite(y) || y < L.mainTop - 2 || y > L.mainTop + L.mainH + 2) return;
      ctx.save();
      ctx.strokeStyle = kind === 'support' ? 'rgba(56,189,248,0.65)' : 'rgba(250,204,21,0.6)';
      ctx.setLineDash(kind === 'support' ? [6, 3] : [2, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(L.padL, px(y));
      ctx.lineTo(L.W - L.padR, px(y));
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = kind === 'support' ? 'rgba(56,189,248,0.9)' : 'rgba(250,204,21,0.9)';
      ctx.font = '10px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'left';
      const label = `${kind === 'support' ? '支撑' : '阻力'} ${level.price.toFixed(2)}`;
      const labelW = ctx.measureText(label).width + 8;
      const labelH = 13;
      let labelX = L.padL + 3;
      let labelY = y - labelH - 2;
      if (labelY < L.mainTop + 1) labelY = y + 3;
      if (labelY + labelH > L.mainTop + L.mainH) labelY = y - labelH - 2;
      // 半透明底，避免文字与 K 线重叠后难以辨认
      ctx.fillStyle = 'rgba(8, 10, 13, 0.78)';
      ctx.fillRect(labelX - 2, labelY - 1, labelW, labelH);
      ctx.fillStyle = kind === 'support' ? 'rgba(96,196,235,0.95)' : 'rgba(231,196,140,0.95)';
      ctx.textBaseline = 'top';
      ctx.fillText(label, labelX + 2, labelY + 1);
      ctx.textBaseline = 'alphabetic';
    };
    (this.levels.supports || []).forEach((l) => draw(l, 'support'));
    (this.levels.resistances || []).forEach((l) => draw(l, 'resistance'));
  }

  drawCostLine(ctx, L, range) {
    if (this.costLine === null) return;
    const y = this.yOf(this.costLine, range, L);
    const top = L.mainTop;
    const bottom = L.mainTop + L.mainH;
    if (y >= top && y <= bottom) {
      ctx.save();
      ctx.strokeStyle = this.theme.gold;
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(L.padL, px(y));
      ctx.lineTo(L.W - L.padR, px(y));
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = this.theme.gold;
      ctx.font = '10px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'right';
      ctx.fillText(`成本 ${this.costLine.toFixed(2)}`, L.W - L.padR - 4, y - 3);
      return;
    }
    // 成本线远离可视价区：改用顶/底边箭头锚定标，避免压扁 K 线
    const atTop = y < top;
    const edgeY = atTop ? top + 8 : bottom - 8;
    ctx.save();
    ctx.fillStyle = this.theme.gold;
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.fillText(`成本 ${this.costLine.toFixed(2)}`, L.W - L.padR - 4, atTop ? edgeY + 3 : edgeY);
    ctx.beginPath();
    const ax = L.W - L.padR - 4;
    ctx.moveTo(ax, atTop ? edgeY + 8 : edgeY - 8);
    ctx.lineTo(ax - 5, atTop ? edgeY + 14 : edgeY - 14);
    ctx.lineTo(ax + 5, atTop ? edgeY + 14 : edgeY - 14);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  drawCandles(ctx, L, range, p0, p1) {
    const bw = Math.max(1, Math.min(18, L.barW * 0.72));
    const now = performance.now();
    for (let p = p0; p <= p1; p++) {
      const b = this.bars[p];
      if (!b) continue;
      let { o, h, l, c } = b;
      if (this.grow && this.grow.pos === p) {
        const t = ease((now - this.grow.t0) / this.grow.dur);
        const targetC = c;
        c = o + (targetC - o) * t;
        h = Math.max(o, c) + (b.h - Math.max(o, b.c)) * t;
        l = Math.min(o, c) - (Math.min(o, b.c) - b.l) * t;
      }
      const x = this.xOf(p, L);
      const color = c >= o ? this.theme.up : this.theme.down;
      const isFuture = this.futureFrom !== null && b.i >= this.futureFrom;
      ctx.save();
      ctx.globalAlpha = isFuture ? 0.45 : 1;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px(x), this.yOf(h, range, L));
      ctx.lineTo(px(x), this.yOf(l, range, L));
      ctx.stroke();
      const yO = this.yOf(o, range, L);
      const yC = this.yOf(c, range, L);
      const top = Math.min(yO, yC);
      const height = Math.max(1, Math.abs(yC - yO));
      ctx.fillRect(x - bw / 2, top, bw, height);
      ctx.restore();
    }
  }

  drawBuyMarker(ctx, L, range) {
    if (this.buyIndex === null || this.buyIndex === undefined) return;
    const pos = this.posOf(this.buyIndex);
    if (pos < this.visibleRange().p0 - 1 || pos > this.visibleRange().p1 + 1) return;
    const x = px(this.xOf(pos, L));
    ctx.save();
    ctx.strokeStyle = this.theme.amber;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, L.mainTop);
    ctx.lineTo(x, L.mainTop + L.mainH + (L.subH ? L.subH + 8 : 0));
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = this.theme.amber;
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('买入时点', x + 4, L.mainTop + L.mainH - 6);
  }

  drawMarkers(ctx, L, range, p0, p1) {
    for (const marker of this.markers) {
      const pos = this.posOf(marker.barIndex);
      if (pos < p0 || pos > p1) continue;
      const b = this.bars[pos];
      if (!b) continue;
      const x = this.xOf(pos, L);
      const isBuy = marker.type === 'B';
      const y = isBuy ? this.yOf(b.l, range, L) + 12 : this.yOf(b.h, range, L) - 12;
      const color = isBuy ? this.theme.up : this.theme.gold;
      ctx.save();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = isBuy ? '#fff' : '#231702';
      ctx.font = 'bold 10px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(marker.type, x, y + 3.5);
      ctx.restore();
    }
  }

  drawAnchors(ctx, L, range, p0, p1) {
    for (const anchor of this.anchors) {
      const pos = this.posOf(anchor.barIndex);
      if (pos < p0 || pos > p1) continue;
      const b = this.bars[pos];
      if (!b) continue;
      const x = this.xOf(pos, L);
      const y = this.yOf(b.h, range, L) - 10;
      ctx.save();
      ctx.fillStyle = this.theme.amber;
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('★', x, y);
      if (L.barW > 6) {
        ctx.font = '9px sans-serif';
        ctx.fillStyle = this.theme.muted;
        const label = anchor.label || '';
        if (ctx.measureText(label).width < L.barW * 6) ctx.fillText(label, x, y - 10);
      }
      ctx.restore();
    }
  }

  drawSub(ctx, L, p0, p1) {
    const top = L.subTop;
    const h = L.subH;
    ctx.save();
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'left';
    if (this.sub === 'vol') {
      let max = 1;
      for (let p = p0; p <= p1; p++) max = Math.max(max, this.bars[p] ? this.bars[p].v : 0);
      const bw = Math.max(1, Math.min(18, L.barW * 0.72));
      for (let p = p0; p <= p1; p++) {
        const b = this.bars[p];
        if (!b) continue;
        const x = this.xOf(p, L);
        const height = (b.v / max) * (h - 2);
        ctx.fillStyle = b.c >= b.o ? this.theme.up : this.theme.down;
        ctx.globalAlpha = this.futureFrom !== null && b.i >= this.futureFrom ? 0.45 : 0.85;
        ctx.fillRect(x - bw / 2, top + h - height, bw, height);
      }
      ctx.globalAlpha = 1;
      this.subLine(ctx, L, this.ind.volMa5, p0, p1, MA_COLORS.ma5, max);
      this.subLine(ctx, L, this.ind.volMa10, p0, p1, MA_COLORS.ma20, max);
      ctx.fillStyle = this.theme.soft;
      ctx.fillText('VOL', L.padL + 2, top + 10);
    } else if (this.sub === 'macd') {
      let max = 0.0001;
      for (let p = p0; p <= p1; p++) {
        for (const key of ['macdDif', 'macdDea', 'macdHist']) {
          const v = this.ind[key] && this.ind[key][p];
          if (Number.isFinite(v)) max = Math.max(max, Math.abs(v));
        }
      }
      const mid = top + h / 2;
      ctx.strokeStyle = this.theme.grid;
      ctx.beginPath();
      ctx.moveTo(L.padL, px(mid));
      ctx.lineTo(L.W - L.padR, px(mid));
      ctx.stroke();
      const bw = Math.max(1, Math.min(10, L.barW * 0.5));
      for (let p = p0; p <= p1; p++) {
        const v = this.ind.macdHist && this.ind.macdHist[p];
        if (!Number.isFinite(v)) continue;
        const x = this.xOf(p, L);
        const y = mid - (v / max) * (h / 2 - 2);
        ctx.fillStyle = v >= 0 ? this.theme.up : this.theme.down;
        ctx.fillRect(x - bw / 2, Math.min(y, mid), bw, Math.max(1, Math.abs(y - mid)));
      }
      this.subLine(ctx, L, this.ind.macdDif, p0, p1, MA_COLORS.ma5, max, true);
      this.subLine(ctx, L, this.ind.macdDea, p0, p1, MA_COLORS.ma20, max, true);
      ctx.fillStyle = this.theme.soft;
      ctx.fillText('MACD', L.padL + 2, top + 10);
    } else if (this.sub === 'rsi') {
      const yOf = (v) => top + h - (clamp(v, 0, 100) / 100) * h;
      ctx.strokeStyle = this.theme.grid;
      ctx.setLineDash([3, 3]);
      for (const level of [30, 70]) {
        ctx.beginPath();
        ctx.moveTo(L.padL, px(yOf(level)));
        ctx.lineTo(L.W - L.padR, px(yOf(level)));
        ctx.stroke();
      }
      ctx.setLineDash([]);
      this.subLine(ctx, L, this.ind.rsi6, p0, p1, MA_COLORS.ma5, 100, false, true);
      this.subLine(ctx, L, this.ind.rsi12, p0, p1, MA_COLORS.ma20, 100, false, true);
      ctx.fillStyle = this.theme.soft;
      ctx.fillText('RSI 30/70', L.padL + 2, top + 10);
    } else {
      let max = 100;
      let min = 0;
      for (let p = p0; p <= p1; p++) {
        for (const key of ['kdjK', 'kdjD', 'kdjJ']) {
          const v = this.ind[key] && this.ind[key][p];
          if (Number.isFinite(v)) { max = Math.max(max, v); min = Math.min(min, v); }
        }
      }
      const span = max - min || 1;
      const yOf = (v) => top + h - ((v - min) / span) * h;
      ctx.strokeStyle = this.theme.grid;
      ctx.setLineDash([3, 3]);
      for (const level of [20, 80]) {
        ctx.beginPath();
        ctx.moveTo(L.padL, px(yOf(level)));
        ctx.lineTo(L.W - L.padR, px(yOf(level)));
        ctx.stroke();
      }
      ctx.setLineDash([]);
      for (const [key, color] of [['kdjK', MA_COLORS.ma5], ['kdjD', MA_COLORS.ma20], ['kdjJ', MA_COLORS.ma60]]) {
        const values = this.ind[key];
        if (!values) continue;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        let started = false;
        for (let p = p0; p <= p1; p++) {
          const v = values[p];
          if (!Number.isFinite(v)) { started = false; continue; }
          const x = this.xOf(p, L);
          const y = yOf(v);
          if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.fillStyle = this.theme.soft;
      ctx.fillText('KDJ 20/80', L.padL + 2, top + 10);
    }
    ctx.restore();
  }

  subLine(ctx, L, values, p0, p1, color, max, symmetric = false, absolute = false) {
    if (!values) return;
    const top = L.subTop;
    const h = L.subH;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    let started = false;
    for (let p = p0; p <= p1; p++) {
      const v = values[p];
      if (!Number.isFinite(v)) { started = false; continue; }
      const x = this.xOf(p, L);
      let y;
      if (absolute) y = top + h - (clamp(v, 0, 100) / 100) * h;
      else if (symmetric) y = top + h / 2 - (v / max) * (h / 2 - 2);
      else y = top + h - (v / max) * (h - 2);
      if (!Number.isFinite(y)) { started = false; continue; }
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  drawTimeAxis(ctx, L, p0, p1) {
    if (!L.timeH) return;
    ctx.fillStyle = this.theme.soft;
    ctx.font = '10px ui-monospace, Menlo, monospace';
    const step = Math.max(1, Math.round(this.span / 5));
    const drawn = [];
    for (let p = p0; p <= p1; p += step) {
      const b = this.bars[p];
      if (!b) continue;
      const x = this.xOf(p, L);
      const w = ctx.measureText(b.d).width;
      if (x - w / 2 < L.padL - 2 || x + w / 2 > L.W - L.padR + 2) continue;
      if (drawn.length && x - drawn[drawn.length - 1] < 44) continue;
      ctx.textAlign = 'center';
      ctx.fillText(b.d, x, L.timeTop + 12);
      drawn.push(x);
    }
  }

  // ------------------------------------------------------------------ 覆盖层
  renderOverlay() {
    if (!this.W) return;
    const ctx = this.overlayCanvas.getContext('2d');
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    const L = this.layout();
    if (!this.bars.length) return;

    if (this.currentNode !== null && this.currentNode !== undefined) {
      const pos = this.posOf(this.currentNode);
      const { p0, p1 } = this.visibleRange();
      if (pos >= p0 && pos <= p1) {
        const x = px(this.xOf(pos, L));
        const b = this.bars[pos];
        const y = this.range ? this.yOf(b.c, this.range, L) : L.mainTop + L.mainH / 2;
        const t = (performance.now() % 1600) / 1600;
        ctx.save();
        ctx.strokeStyle = this.theme.amber;
        ctx.globalAlpha = 0.35;
        ctx.setLineDash([2, 4]);
        ctx.beginPath();
        ctx.moveTo(x, L.mainTop);
        ctx.lineTo(x, L.mainTop + L.mainH);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.9 * (1 - t);
        ctx.beginPath();
        ctx.arc(x, y, 6 + t * 16, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = this.theme.amber;
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    if (this.cross !== null && this.cross !== undefined) {
      const pos = this.cross;
      const b = this.bars[pos];
      if (b) {
        const x = px(this.xOf(pos, L));
        ctx.save();
        ctx.strokeStyle = 'rgba(230,237,247,0.55)';
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, L.mainTop);
        ctx.lineTo(x, L.mainTop + L.mainH + (L.subH ? L.subH + 8 : 0));
        ctx.stroke();
        if (Number.isFinite(this.crossY)) {
          const y = px(clamp(this.crossY, L.mainTop, L.mainTop + L.mainH));
          ctx.beginPath();
          ctx.moveTo(L.padL, y);
          ctx.lineTo(L.W - L.padR, y);
          ctx.stroke();
          const price = this.range ? this.range.hi - ((y - L.mainTop) / L.mainH) * (this.range.hi - this.range.lo) : 0;
          ctx.setLineDash([]);
          ctx.fillStyle = 'rgba(26,36,54,0.95)';
          ctx.fillRect(L.W - L.padR + 1, y - 9, L.padR - 2, 18);
          ctx.fillStyle = this.theme.text;
          ctx.font = '10px ui-monospace, Menlo, monospace';
          ctx.textAlign = 'left';
          ctx.fillText(price.toFixed(this.opts.priceDigits), L.W - L.padR + 4, y + 3.5);
        }
        if (L.timeH) {
          ctx.setLineDash([]);
          ctx.fillStyle = 'rgba(26,36,54,0.95)';
          ctx.fillRect(x - 18, L.timeTop, 36, 16);
          ctx.fillStyle = this.theme.text;
          ctx.font = '10px ui-monospace, Menlo, monospace';
          ctx.textAlign = 'center';
          ctx.fillText(b.d, x, L.timeTop + 11);
        }
        ctx.restore();
      }
    }
  }

  setCross(pos, y) {
    this.cross = pos;
    this.crossY = y;
    this.renderOverlay();
    this.opts.onCrosshair && this.opts.onCrosshair(pos === null || pos === undefined ? null : this.barAt(pos), pos);
  }

  // ------------------------------------------------------------------ 播放
  async playBars(bars, indicators, { speedMs = 240, onBar, onDone } = {}) {
    const token = Symbol('play');
    this.playToken = token;
    this.playSkip = false;
    for (let k = 0; k < bars.length; k++) {
      while (this.playPaused && this.playToken === token && !this.playSkip) {
        await sleep(60);
      }
      if (this.playToken !== token) return;
      if (this.playSkip) {
        this.appendSeries(bars.slice(k), sliceFrom(indicators, k));
        this.grow = null;
        this.scrollToLatest(false);
        this.render();
        if (onBar) onBar(this.bars[this.bars.length - 1], bars.length - 1, bars.length);
        break;
      }
      this.appendSeries([bars[k]], sliceFrom(indicators, k));
      this.grow = { pos: this.bars.length - 1, t0: performance.now(), dur: Math.min(speedMs, 180) };
      this.scrollToLatest(false);
      this.render();
      if (onBar) onBar(this.bars[this.bars.length - 1], k, bars.length);
      await sleep(speedMs);
    }
    if (this.playToken === token) {
      this.grow = null;
      this.render();
      if (onDone) onDone();
    }
  }

  skipPlay() {
    this.playPaused = false;
    this.playSkip = true;
  }

  pausePlay(paused) {
    this.playPaused = Boolean(paused);
  }

  cancelPlay() {
    this.playToken = null;
    this.playPaused = false;
  }

  get playing() {
    return this.playToken !== null;
  }

  // ------------------------------------------------------------------ 读数
  readout(pos) {
    const p = clamp(pos, 0, this.bars.length - 1);
    const b = this.bars[p];
    if (!b) return '';
    const fmt = (v, digits = 2) => (Number.isFinite(v) ? v.toFixed(digits) : '—');
    if (this.sub === 'vol') {
      const v5 = this.ind.volMa5 && this.ind.volMa5[p];
      const v10 = this.ind.volMa10 && this.ind.volMa10[p];
      return `量 ${Math.round(b.v)} · MV5 ${fmt(v5, 0)} · MV10 ${fmt(v10, 0)}`;
    }
    if (this.sub === 'macd') {
      return `DIF ${fmt(this.ind.macdDif && this.ind.macdDif[p], 3)} · DEA ${fmt(this.ind.macdDea && this.ind.macdDea[p], 3)} · HIST ${fmt(this.ind.macdHist && this.ind.macdHist[p], 3)}`;
    }
    if (this.sub === 'rsi') {
      return `RSI6 ${fmt(this.ind.rsi6 && this.ind.rsi6[p], 1)} · RSI12 ${fmt(this.ind.rsi12 && this.ind.rsi12[p], 1)} · RSI24 ${fmt(this.ind.rsi24 && this.ind.rsi24[p], 1)}`;
    }
    return `K ${fmt(this.ind.kdjK && this.ind.kdjK[p], 1)} · D ${fmt(this.ind.kdjD && this.ind.kdjD[p], 1)} · J ${fmt(this.ind.kdjJ && this.ind.kdjJ[p], 1)}`;
  }

  maReadout(pos) {
    const p = clamp(pos, 0, this.bars.length - 1);
    const pick = (key) => {
      const v = this.ind[key] && this.ind[key][p];
      return Number.isFinite(v) ? v.toFixed(2) : '—';
    };
    const parts = [`MA5 ${pick('ma5')}`, `MA20 ${pick('ma20')}`];
    if (this.overlays.ma60) parts.push(`MA60 ${pick('ma60')}`);
    if (this.overlays.boll) parts.push(`BW ${this.ind.bollBw && Number.isFinite(this.ind.bollBw[p]) ? (this.ind.bollBw[p] * 100).toFixed(1) + '%' : '—'}`);
    return parts.join(' · ');
  }
}

function sliceFrom(indicators, k) {
  const out = {};
  for (const key of Object.keys(indicators || {})) out[key] = indicators[key].slice(k);
  return out;
}

// ---------------------------------------------------------------------- 净值对比图
export class EquityChart {
  constructor(wrap, canvas, opts = {}) {
    this.wrap = wrap;
    this.canvas = canvas;
    this.opts = Object.assign({ onCross: null }, opts);
    this.points = [];
    this.cross = null;
    this.theme = null;
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(wrap);
    this.resize();
  }

  destroy() {
    this.observer.disconnect();
  }

  resize() {
    const rect = this.wrap.getBoundingClientRect();
    this.W = Math.max(160, Math.floor(rect.width));
    this.H = Math.max(120, Math.floor(rect.height));
    this.dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    this.canvas.width = Math.floor(this.W * this.dpr);
    this.canvas.height = Math.floor(this.H * this.dpr);
    this.theme = {
      up: css('--up', '#f24957'),
      down: css('--down', '#00b578'),
      text: css('--text', '#e6edf7'),
      muted: css('--muted', '#8e9eb7'),
      soft: css('--soft', '#64748b'),
      grid: css('--grid', 'rgba(148,163,184,0.08)'),
      amber: css('--amber', '#f59e0b'),
    };
    this.render();
  }

  setData(points) {
    this.points = points || [];
    this.render();
  }

  setCross(index) {
    this.cross = index;
    this.render();
    if (this.opts.onCross) this.opts.onCross(index === null ? null : this.points[index]);
  }

  indexFromX(x) {
    if (!this.points.length) return null;
    const padL = 8;
    const padR = 56;
    const w = this.W - padL - padR;
    const ratio = clamp((x - padL) / w, 0, 1);
    return Math.round(ratio * (this.points.length - 1));
  }

  render() {
    if (!this.W) return;
    const ctx = this.canvas.getContext('2d');
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    const pts = this.points;
    if (!pts.length) return;
    const padL = 8;
    const padR = 56;
    const padT = 10;
    const padB = 18;
    const w = this.W - padL - padR;
    const h = this.H - padT - padB;
    const values = [];
    for (const p of pts) {
      if (Number.isFinite(p.equity)) values.push(p.equity);
      if (Number.isFinite(p.bh)) values.push(p.bh);
    }
    const base = pts[0].bh || pts[0].equity || 100000;
    let lo = Math.min(...values, base);
    let hi = Math.max(...values, base);
    const pad = (hi - lo) * 0.12 || 1;
    lo -= pad;
    hi += pad;
    const xOf = (i) => padL + (i / Math.max(1, pts.length - 1)) * w;
    const yOf = (v) => padT + ((hi - v) / (hi - lo)) * h;

    ctx.strokeStyle = this.theme.grid;
    ctx.lineWidth = 1;
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.fillStyle = this.theme.soft;
    ctx.textAlign = 'left';
    for (let i = 0; i <= 3; i++) {
      const y = px(padT + (h / 3) * i);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(this.W - padR, y);
      ctx.stroke();
      const value = hi - ((hi - lo) / 3) * i;
      ctx.fillText(((value / base - 1) * 100).toFixed(1) + '%', this.W - padR + 4, y + 3);
    }
    // 0% 基准线
    ctx.save();
    ctx.strokeStyle = 'rgba(230,237,247,0.35)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, px(yOf(base)));
    ctx.lineTo(this.W - padR, px(yOf(base)));
    ctx.stroke();
    ctx.restore();

    // 最大回撤阴影（玩家净值低于历史峰值区间）
    ctx.save();
    ctx.beginPath();
    let peak = -Infinity;
    let started = false;
    pts.forEach((p, i) => {
      if (!Number.isFinite(p.equity)) return;
      peak = Math.max(peak, p.equity);
      const x = xOf(i);
      const y = yOf(peak);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    });
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      if (!Number.isFinite(p.equity)) continue;
      ctx.lineTo(xOf(i), yOf(p.equity));
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(242,73,87,0.14)';
    ctx.fill();
    ctx.restore();

    const line = (key, color, dashed) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = dashed ? 1.2 : 1.8;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      let begun = false;
      pts.forEach((p, i) => {
        const v = p[key];
        if (!Number.isFinite(v)) { begun = false; return; }
        const x = xOf(i);
        const y = yOf(v);
        if (!begun) { ctx.moveTo(x, y); begun = true; } else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    };
    line('bh', this.theme.muted, true);
    line('equity', this.theme.amber, false);

    ctx.fillStyle = this.theme.soft;
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    const step = Math.max(1, Math.floor(pts.length / 5));
    let lastX = -Infinity;
    for (let i = 0; i < pts.length; i += step) {
      const x = xOf(i);
      const label = pts[i].d || '';
      const w = ctx.measureText(label).width;
      if (x - w / 2 < 2 || x + w / 2 > this.W - 2) continue;
      if (x - lastX < 46) continue;
      ctx.fillText(label, x, this.H - 5);
      lastX = x;
    }

    if (this.cross !== null && this.cross !== undefined && pts[this.cross]) {
      const x = px(xOf(this.cross));
      ctx.save();
      ctx.strokeStyle = 'rgba(230,237,247,0.5)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + h);
      ctx.stroke();
      ctx.restore();
    }
  }
}
