// 复盘覆盖层：技术模式复盘（四维评分 / 净值对比 / 全走势交互图 / 逐笔诊断 / 理论卡）与事件模式整局复盘
import { KChart, EquityChart } from './chart.js?v=20261205-event-ui-2';
import { attachGestures } from './gestures.js';
import { el, clearNode, fmtMoney, fmtPct, fmtPrice, fmtWan, dirClass } from './format.js';
import { openDrawer, settings } from './ui.js';

let cleanup = null;

export function openReview({ title, build, onAgain, onMode, onClose }) {
  const overlay = document.getElementById('review-overlay');
  const scroll = document.getElementById('review-scroll');
  document.getElementById('review-title').textContent = title;
  clearNode(scroll);
  if (cleanup) {
    cleanup();
    cleanup = null;
  }
  cleanup = build(scroll) || null;
  overlay.hidden = false;
  overlay.scrollTop = 0;
  document.getElementById('btn-review-again').onclick = () => {
    closeReview();
    if (onAgain) onAgain();
  };
  document.getElementById('btn-review-mode').onclick = () => {
    closeReview();
    if (onMode) onMode();
  };
  document.getElementById('btn-review-close').onclick = () => {
    closeReview();
    if (onClose) onClose();
  };
  document.getElementById('btn-review-theories').onclick = () => openDrawer('drawer-theories');
}

export function closeReview() {
  const overlay = document.getElementById('review-overlay');
  if (!overlay || overlay.hidden) return;
  overlay.hidden = true;
  if (cleanup) {
    cleanup();
    cleanup = null;
  }
  clearNode(document.getElementById('review-scroll'));
}

export function isReviewOpen() {
  const overlay = document.getElementById('review-overlay');
  return overlay && !overlay.hidden;
}

// ---------------------------------------------------------------------- 技术模式复盘
export function renderTechReview(container, payload) {
  const summary = payload.summary;
  const review = summary;
  const nodes = review.nodes || [];
  const decisionsByNode = new Map((payload.decisions || []).map((d) => [d.nodeIndex, d]));

  // 1. 英雄战绩卡
  const hero = el('section', { class: 'hero-card' }, [
    el('p', { class: 'eyebrow', text: `${payload.stockAlias} · ${payload.mode === 'blind' ? '盲测挑战' : '标准提示'}` }),
    el('div', { class: `hero-return ${dirClass(review.totalReturnPct)}`, text: fmtPct(review.totalReturnPct) }),
    el('p', { class: 'hero-sub', text: `最终资产 ${fmtMoney(review.finalEquity)} · 净盈亏 ${fmtMoney(review.netPnl)}` }),
    el('p', { class: 'hero-sub', text: `同期买入躺赢 ${fmtPct(review.benchmark.returnPct)} · Alpha ${fmtPct(review.alphaPct)}` }),
    el('div', { class: 'grade-stamp' }, [
      el('span', { text: review.score.grade }),
      el('small', { text: review.score.gradeLabel }),
    ]),
    el('div', { class: 'tag-row' }, (review.tags || []).map((tag) => el('span', { class: 'style-tag', title: tag.evidence, text: tag.label }))),
    review.tags && review.tags.length
      ? el('p', { class: 'hero-sub', text: review.tags.map((t) => `${t.label}：${t.evidence}`).join('；') })
      : null,
  ]);

  // 2. 四维得分
  const dims = el('div', { class: 'dim-grid' });
  Object.values(review.score.dims).forEach((dim) => {
    dims.append(
      el('div', { class: 'dim-row' }, [
        el('span', { text: `${dim.label} ${dim.weight}%` }),
        el('div', { class: 'dim-bar' }, [el('i', { style: `width:${Math.max(2, dim.value)}%` })]),
        el('span', { class: 'dim-val', text: dim.value.toFixed(1) }),
        el('span', { class: 'dim-detail', text: dim.detail }),
      ])
    );
  });
  const scorePanel = el('section', { class: 'panel' }, [
    el('h3', {}, [el('b', { text: `盘感评分 ${review.score.total}` }), ` / 100 · ${review.score.gradeLabel}`]),
    dims,
    ...(review.score.penalties || []).map((p) => el('p', { class: 'cf-note', text: `纪律扣分：${p.evidence}` })),
    ...(review.score.caps || []).map((c) => el('p', { class: 'cf-note', text: `封顶规则：${c.reason}` })),
  ]);

  // 3. 指标网格
  const metric = (label, value, hint) =>
    el('div', { class: 'metric' }, [el('small', { text: label }), el('div', { class: 'metric-v', text: value }), hint ? el('span', { class: 'hint', text: hint }) : null]);
  const metrics = el('section', { class: 'panel' }, [
    el('h3', {}, [el('b', { text: '核心指标' }), ' · 同窗口公平基准']),
    el('div', { class: 'metric-grid' }, [
      metric('胜率', `${review.winRatePct.toFixed(2)}%`, `${review.roundCount} 个完整回合`),
      metric('盈亏比', review.profitFactor === null ? '—' : review.profitFactor.toFixed(2), '盈利回合 / 亏损回合'),
      metric('最惨回撤', `${review.maxDrawdownPct.toFixed(2)}%`, '相对历史最高净值'),
      metric('有效成交', `${review.tradeCount} 次`, `持仓时间占比 ${review.holdingRatioPct.toFixed(0)}%`),
      metric('基准入场价', fmtPrice(review.benchmark.entryPrice), '节点 1 收盘价'),
      metric('基准结算价', fmtPrice(review.benchmark.settlePrice), review.endedEarly ? `提前结算于节点 ${review.endNode}` : '终局收盘价'),
      metric('躺赢基准收益', fmtPct(review.benchmark.returnPct), '同样手续费口径'),
      metric('跑赢基准', fmtPct(review.alphaPct), '你的收益 − 躺赢收益'),
    ]),
    el('p', { class: 'cf-note', text: review.benchmark.note }),
  ]);

  // 4. 剧本 / 历史标的揭秘
  const reveal = payload.reveal || {};
  const revealBody =
    reveal.kind === 'historical'
      ? [
          el('p', {}, [el('b', { text: `${reveal.name}（${reveal.symbol}）` }), ` · ${reveal.market} · ${reveal.dateRange}`]),
          el('p', { class: 'cf-note', text: `历史年份区间：${reveal.yearRange || '—'}；${reveal.note || ''}` }),
        ]
      : [
          el('p', {}, [el('b', { text: reveal.scriptName || '经典剧本' }), ` · 走向：${reveal.branchLabel || '标准'}`]),
          el('p', { class: 'cf-note', text: reveal.summary || '' }),
          el('p', { class: 'cf-note', text: '阶段色带与 ★ 锚点标注的是"已经发生的价格行为"，不是对未来的预测。' }),
        ];
  const revealPanel = el('section', { class: 'panel' }, [
    el('h3', {}, [el('b', { text: reveal.kind === 'historical' ? '真实历史标的揭晓' : '剧本揭秘' })]),
    ...revealBody,
  ]);

  // 4.1 模拟基本面卡（仅程序化行情；历史回放为 null，不编造）
  const f = review.fundamentals || null;
  const fundPanel = el('section', { class: 'panel' }, [
    el('h3', {}, [el('b', { text: '模拟基本面' }), ' · 虚构公司，非真实财报']),
    f
      ? el('div', {}, [
          el('div', { class: 'metric-grid' }, [
            metric('行业', f.industry, f.mainBusiness),
            metric('营收趋势', f.trendLabel, `近四季 ${f.quarters[3].revenueYoYPct}% → ${f.quarters[0].revenueYoYPct}%`),
            metric('最新净利率', `${f.netMarginPct}%`, `ROE ${f.roePct}%`),
            metric('估值', `PE ${f.pe}`, `PB ${f.pb}`),
            metric('资产负债率', `${f.debtRatioPct}%`, `经营现金流${f.operatingCashFlowTrend.label}`),
          ]),
          el('p', {}, [el('b', { text: '护城河：' }), f.moat]),
          el('p', {}, [el('b', { text: '风险：' }), f.risk]),
          el('p', { class: 'cf-note', text: f.summary }),
          el('p', { class: 'cf-note', text: `${f.asOf} · ${f.note}` }),
          el('p', { class: 'cf-note', text: f.caveat }),
        ])
      : el('p', { class: 'cf-note', text: '历史回放模式没有基本面数据（不编造任何财务数字）。' }),
  ]);

  // 4.2 基本面 vs 技术面
  const ft = review.fundamentalTech || { available: false, note: '—' };
  const crossPanel = el('section', { class: 'panel' }, [
    el('h3', {}, [el('b', { text: '基本面 vs 技术面' }), ' · 对照而非预测']),
    ft.available
      ? el('div', {}, [
          el('p', {}, [el('b', { text: ft.headline })]),
          el('p', {}, [
            `基本面：${ft.fundamentalTrend.label} · 价格：${ft.priceTrend.label} · 关系：`,
            ft.alignment === 'divergent' ? '背离' : ft.alignment === 'aligned' ? '同向' : '混合',
          ]),
          el('p', { class: 'cf-note', text: ft.note }),
          ft.caveat ? el('p', { class: 'cf-note', text: ft.caveat }) : null,
        ])
      : el('p', { class: 'cf-note', text: ft.note || '—' }),
  ]);

  // 4.3 纯因果技术面状态
  const a = payload.analysis || review.analysis || null;
  const safe = (v, suffix = '') => (v === null || v === undefined ? '—' : `${v}${suffix}`);
  const analysisPanel = el('section', { class: 'panel' }, [
    el('h3', {}, [el('b', { text: '技术面状态' }), ' · 只描述已发生的状态']),
    a
      ? el('div', {}, [
          el('div', { class: 'metric-grid' }, [
            metric('日线趋势', a.trend.daily.label, a.trend.daily.alignmentLabel),
            metric('周线趋势', a.trend.weekly.label, `MA5 ${safe(a.trend.weekly.ma5)} / MA10 ${safe(a.trend.weekly.ma10)}`),
            metric('ADX', safe(a.trend.adx.value), `${a.trend.adx.strengthLabel} · +DI ${safe(a.trend.adx.plusDI)} / -DI ${safe(a.trend.adx.minusDI)}`),
            metric('MACD', a.momentum.macd.stateLabel, `DIF ${safe(a.momentum.macd.dif)} / DEA ${safe(a.momentum.macd.dea)} / 柱 ${safe(a.momentum.macd.hist)}`),
            metric('RSI', `6: ${safe(a.momentum.rsi.rsi6)} · 12: ${safe(a.momentum.rsi.rsi12)}`, a.momentum.rsi.label),
            metric('KDJ', a.momentum.kdj.stateLabel, `K ${safe(a.momentum.kdj.k)} / D ${safe(a.momentum.kdj.d)} / J ${safe(a.momentum.kdj.j)}`),
            metric('波动', `ATR ${safe(a.volatility.atrPct, '%')}`, `ATR分位 ${safe(a.volatility.atrPercentile20)} · 布林带宽 ${safe(a.volatility.bollBwPct, '%')}`),
            metric('量能', `量比 ${safe(a.volume.ratio)}`, `OBV20 ${a.volume.label}`),
            metric('相对强弱', a.relativeStrength ? a.relativeStrength.label : '不可用', a.relativeStrength ? `vs大盘 ${safe(a.relativeStrength.vsMarketPct, '%')} / vs板块 ${safe(a.relativeStrength.vsSectorPct, '%')}` : '未导入指数/板块数据'),
            metric('K线形态', a.pattern.label, a.pattern.evidence),
            metric('最近支撑', a.levels.support ? fmtPrice(a.levels.support.price) : '—', a.levels.supportDistancePct === null ? '' : `距离 ${a.levels.supportDistancePct}%`),
            metric('最近阻力', a.levels.resistance ? fmtPrice(a.levels.resistance.price) : '—', a.levels.resistanceDistancePct === null ? '' : `距离 ${a.levels.resistanceDistancePct}%`),
          ]),
          el('p', { class: 'cf-note', text: `客观证据：${a.evidence.join(' ')}` }),
          el('p', { class: 'cf-note', text: `失效条件：价格放量跌破最近支撑 ¥${safe(a.levels.support ? a.levels.support.price : null)} 时，上述状态需要重新评估。` }),
          el('p', { class: 'cf-note', text: a.disclaimer }),
        ])
      : el('p', { class: 'cf-note', text: '当前没有可用的技术面状态。' }),
  ]);

  // 4.4 消息时间线与跳空/涨跌停标注（复盘才出现）
  const news = review.newsTimeline || [];
  const gaps = review.gapEvents || [];
  const limits = review.limitEvents || [];
  const newsPanel = el('section', { class: 'panel' }, [
    el('h3', {}, [el('b', { text: '虚构消息与事件标注' }), ' · 只在复盘揭晓']),
    news.length
      ? el('div', {}, news.map((item) =>
          el('p', { class: 'cf-note' }, [el('b', { text: `${item.date} · ${item.title}：` }), item.text])
        ))
      : el('p', { class: 'cf-note', text: '本局没有消息时间线。' }),
    gaps.length
      ? el('p', {}, [el('b', { text: '跳空标注：' }), gaps.map((g) => `${g.date} ${g.gapPct}%（量比 ${g.volumeRatio}，${g.label}）`).join('；')])
      : null,
    limits.length
      ? el('p', {}, [el('b', { text: '涨跌停标注：' }), limits.map((l) => `${l.date} ${l.label}（量比 ${l.volumeRatio}）`).join('；')])
      : null,
  ]);

  // 5. 净值 vs 躺赢基准
  const equityWrap = el('div', { class: 'equity-canvas-wrap' });
  const equityCanvas = el('canvas');
  equityWrap.append(equityCanvas);
  const equityReadout = el('p', { class: 'cf-note', text: '滑动或悬停查看每日净值与 Alpha 差值' });
  const equityPanel = el('section', { class: 'panel' }, [
    el('h3', {}, [el('b', { text: '净值 vs 买入躺赢' }), ' · 同窗口对比']),
    equityWrap,
    el('div', { class: 'chart-legend' }, [
      el('span', {}, [el('i', { style: 'background:#f59e0b' }), '你的净值']),
      el('span', {}, [el('i', { style: 'background:#8e9eb7' }), '躺赢基准（虚线）']),
      el('span', {}, [el('i', { style: 'background:rgba(242,73,87,0.5)' }), '回撤阴影']),
    ]),
    equityReadout,
  ]);

  // 6. 全走势交互复盘图
  const chartWrap = el('div', { class: 'review-chart-wrap' });
  const mainCanvas = el('canvas');
  const overlayCanvas = el('canvas', { class: 'overlay-canvas' });
  chartWrap.append(mainCanvas, overlayCanvas);
  const chartPanel = el('section', { class: 'panel' }, [
    el('h3', {}, [el('b', { text: '全走势复盘' }), ' · 阶段色带 / B-S 标记 / ★ 理论锚点']),
    chartWrap,
    el('div', { class: 'chart-legend' }, [
      el('span', {}, [el('i', { style: 'background:#f59e0b' }), '★ 关键理论锚点']),
      el('span', {}, [el('i', { style: 'background:var(--up)' }), 'B 买入']),
      el('span', {}, [el('i', { style: 'background:var(--gold)' }), 'S 卖出']),
      el('span', { text: '点击图上标记或下方节点行可聚焦对应位置' }),
    ]),
  ]);

  // 7. 环境感知 + 反事实
  const sense = review.envSense || { rows: [] };
  const cf = review.counterfactual || {};
  const envPanel = el('section', { class: 'panel' }, [
    el('h3', {}, [el('b', { text: '环境感知诊断' }), ' · 不计入总分']),
    el('div', { class: 'env-sense' }, [
      el('div', { class: 'score', text: `${sense.score}` }),
      el('p', {}, [el('b', { text: sense.label }), ` · ${sense.detail || ''}`]),
      el('div', { class: 'env-rows' }, (sense.rows || []).map((row) =>
        el('div', { class: 'env-row' }, [
          el('span', { text: `节点${row.nodeIndex}` }),
          el('span', { text: row.action === 'BUY' ? '买入' : row.action === 'SELL' ? '卖出' : '观望' }),
          el('span', { text: `${row.weather || '—'}（顺风度 ${row.tailwind >= 0 ? '+' : ''}${row.tailwind}）` }),
          el('span', { class: dirClass(row.alignment), text: row.alignment >= 0 ? '契合' : '逆向' }),
        ])
      )),
      el('p', { class: 'cf-note', text: sense.note || '' }),
    ]),
    el('h3', { style: 'margin-top:14px' }, [el('b', { text: '反事实对照' }), ' · 只用当时可见信息']),
    el('div', { class: 'cf-grid' }, [
      el('div', { class: 'cf-cell' }, [el('small', { text: '空仓到底' }), el('b', { text: fmtPct(cf.alwaysCashPct || 0) })]),
      el('div', { class: 'cf-cell' }, [el('small', { text: '买入躺赢' }), el('b', { class: dirClass(cf.buyAndHoldPct), text: fmtPct(cf.buyAndHoldPct || 0) })]),
      el('div', { class: 'cf-cell' }, [el('small', { text: '环境过滤策略' }), el('b', { class: dirClass(cf.envPolicyPct), text: fmtPct(cf.envPolicyPct || 0) })]),
    ]),
    el('p', { class: 'cf-note', text: `你的结果：${fmtPct(cf.playerPct || 0)}。${cf.note || ''}` }),
  ]);

  // 8. 逐笔诊断时间线
  const timeline = el('div', { class: 'timeline' });
  const nodeItems = new Map();
  nodes.forEach((node) => {
    const dec = decisionsByNode.get(node.nodeIndex);
    const actionText = node.action === 'BUY' ? '买入' : node.action === 'SELL' ? '卖出' : node.action === 'HOLD' ? '观望/持有' : '未决策';
    const body = el('div', { class: 'tl-body', hidden: true }, [
      el('p', {}, [el('b', { text: '操作点评：' }), node.comment]),
      node.stage ? el('p', {}, [el('b', { text: '所处阶段：' }), `${node.stage.label}（${node.stage.anchorLabel}）`]) : null,
      node.analysis
        ? el('p', {}, [
            el('b', { text: '当时技术面：' }),
            `日线${node.analysis.trend.daily.label} · 周线${node.analysis.trend.weekly.label} · ADX ${node.analysis.trend.adx.value === null ? '—' : node.analysis.trend.adx.value} · 量比 ${node.analysis.volume.ratio === null ? '—' : node.analysis.volume.ratio} · ${node.analysis.pattern.label}`,
          ])
        : null,
      el('div', { class: 'tl-snapshot' }, [
        el('span', { text: `收盘 ${fmtPrice(node.snapshot.close)}` }),
        el('span', { text: `MA20 ${node.snapshot.ma20 === null ? '—' : fmtPrice(node.snapshot.ma20)}` }),
        el('span', { text: `RSI6 ${node.snapshot.rsi6 === null ? '—' : node.snapshot.rsi6}` }),
        el('span', { text: `MACD柱 ${node.snapshot.macdHist}` }),
        el('span', { text: `量比 ${node.snapshot.volumeRatio}` }),
        el('span', { text: `带宽 ${node.snapshot.bollBwPct === null ? '—' : node.snapshot.bollBwPct + '%'}` }),
      ]),
      el('p', {}, [el('b', { text: '当时环境：' }), `${node.env.weather || '—'} · 大盘${node.env.market || '—'} · 板块${node.env.sector || '—'} · ${node.env.liquidity || '—'} · ${node.env.volatility || '—'}`]),
      node.segmentAttribution && node.segmentAttribution.available
        ? el('p', {}, [
            el('b', { text: '本段归因：' }),
            `区间 ${fmtPct(node.segmentAttribution.totalPct)} = 大盘 ${fmtPct(node.segmentAttribution.marketPct)} + 板块 ${fmtPct(node.segmentAttribution.sectorPct)} + 个股自身 ${fmtPct(node.segmentAttribution.idiosyncraticPct)}（主导：${node.segmentAttribution.dominantLabel}）`,
          ])
        : el('p', { text: '本段无法做市场/板块归因（未导入指数与板块数据）。' }),
      dec && dec.shares ? el('p', {}, [el('b', { text: '成交：' }), `${dec.shares} 股 @ ${fmtPrice(dec.dealPrice)}，费用 ${fmtMoney(dec.fee + (dec.stamp || 0))}`]) : null,
    ]);
    const head = el('button', { class: 'tl-head', type: 'button' }, [
      el('span', { class: 'tl-node', text: `节点${node.nodeIndex}` }),
      el('span', { class: 'tl-action', text: `${actionText}${node.ratio ? ` ${Math.round(node.ratio * 100)}%` : ''} @ ${fmtPrice(node.price)}` }),
      el('span', { class: `tl-grade ${node.grade}`, text: node.grade }),
      el('span', { class: 'num', text: `后10根 ${fmtPct(node.chg10Pct)}` }),
    ]);
    const item = el('div', { class: 'tl-item' }, [head, body]);
    head.addEventListener('click', () => {
      const willShow = body.hidden;
      body.hidden = !willShow;
      if (willShow) focusNode(node.nodeIndex);
    });
    nodeItems.set(node.nodeIndex, { item, body });
    timeline.append(item);
  });
  const timelinePanel = el('section', { class: 'panel' }, [
    el('h3', {}, [el('b', { text: '10 节点逐笔诊断' }), ' · 点击展开并聚焦图上位置']),
    timeline,
  ]);

  // 9. 理论卡
  const theoryPanel = el('section', { class: 'panel' }, [
    el('h3', {}, [el('b', { text: '本局涉及的技术理论' }), ' · 观察而非原因']),
    el('div', { class: 'theory-grid' }, (review.theories || []).map((theory) =>
      el('div', { class: 'theory-card' }, [
        el('h4', { text: theory.title }),
        el('p', {}, [el('b', { text: '通俗定义：' }), theory.plainDef]),
        el('p', {}, [el('b', { text: '判定规则：' }), theory.keyRule]),
        el('p', { class: 'trap' }, [el('b', { text: '常见陷阱：' }), theory.trap]),
        el('p', { class: 'inv' }, [el('b', { text: '失效条件：' }), theory.invalidation]),
        el('p', {}, [el('b', { text: '环境提醒：' }), theory.envNote]),
      ])
    )),
  ]);

  container.append(hero, scorePanel, metrics, fundPanel, crossPanel, analysisPanel, newsPanel, revealPanel, equityPanel, chartPanel, envPanel, timelinePanel, theoryPanel);
  container.append(el('p', { class: 'disclaimer', text: payload.disclaimer || '' }));

  // ---- 图表实例
  const equityChart = new EquityChart(equityWrap, equityCanvas, {
    onCross: (point) => {
      if (!point) {
        equityReadout.textContent = '滑动或悬停查看每日净值与 Alpha 差值';
        return;
      }
      const diff = (point.equity || 0) - (point.bh || 0);
      equityReadout.textContent = `${point.d}：你的净值 ${fmtMoney(point.equity)} · 躺赢 ${fmtMoney(point.bh)} · 差值 ${fmtMoney(diff)}`;
    },
  });
  equityChart.setData(review.equityCurve || []);
  equityWrap.addEventListener('pointermove', (event) => {
    const rect = equityWrap.getBoundingClientRect();
    equityChart.setCross(equityChart.indexFromX(event.clientX - rect.left));
  });
  equityWrap.addEventListener('pointerleave', () => equityChart.setCross(null));

  const kchart = new KChart(chartWrap, mainCanvas, overlayCanvas, {
    defaultSpan: window.innerWidth >= 900 ? 90 : 60,
    showSub: true,
  });
  kchart.setSeries({ bars: payload.bars, indicators: payload.indicators, visibleStart: payload.visibleStart });
  kchart.setOverlays({ ma: settings.overlays.ma, ma60: settings.overlays.ma60, boll: settings.overlays.boll, sr: false });
  kchart.setSubChart(settings.sub);
  kchart.setMarkers((payload.decisions || []).filter((d) => d.action !== 'HOLD').map((d) => ({ barIndex: d.barIndex, type: d.action === 'BUY' ? 'B' : 'S' })));
  kchart.setNodes(payload.nodes || [], null);
  kchart.setReviewExtras({
    stages: payload.stages || [],
    anchors: payload.anchors || [],
    futureFrom: review.endedEarly ? review.settleIndex + 1 : null,
  });
  kchart.scrollToLatest(false);
  const detach = attachGestures(chartWrap, kchart, {});

  const focusNode = (nodeIndex) => {
    const node = nodes.find((n) => n.nodeIndex === nodeIndex);
    if (!node) return;
    kchart.focusBar(node.barIndex);
    nodeItems.forEach(({ item }, key) => item.classList.toggle('active', key === nodeIndex));
    const entry = nodeItems.get(nodeIndex);
    if (entry) entry.item.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  // 点击图上 B/S/★ 标记联动到对应节点
  let downX = 0;
  let downY = 0;
  const onPointerDown = (event) => {
    downX = event.clientX;
    downY = event.clientY;
  };
  const onClick = (event) => {
    if (Math.abs(event.clientX - downX) > 6 || Math.abs(event.clientY - downY) > 6) return;
    const rect = chartWrap.getBoundingClientRect();
    const pos = kchart.posFromX(event.clientX - rect.left);
    const bar = kchart.barAt(pos);
    if (!bar) return;
    const candidates = [];
    (payload.decisions || []).forEach((d) => {
      if (d.action !== 'HOLD') candidates.push({ barIndex: d.barIndex, nodeIndex: d.nodeIndex });
    });
    (payload.anchors || []).forEach((anchor) => {
      const node = nodes.reduce((best, n) =>
        Math.abs(n.barIndex - anchor.barIndex) < Math.abs(best.barIndex - anchor.barIndex) ? n : best, nodes[0]);
      if (node) candidates.push({ barIndex: anchor.barIndex, nodeIndex: node.nodeIndex });
    });
    const hit = candidates.find((c) => Math.abs(c.barIndex - bar.i) <= 1);
    if (hit) {
      const entry = nodeItems.get(hit.nodeIndex);
      if (entry) entry.body.hidden = false;
      focusNode(hit.nodeIndex);
    }
  };
  chartWrap.addEventListener('pointerdown', onPointerDown);
  chartWrap.addEventListener('click', onClick);

  return () => {
    detach();
    chartWrap.removeEventListener('pointerdown', onPointerDown);
    chartWrap.removeEventListener('click', onClick);
    kchart.destroy();
    equityChart.destroy();
  };
}

// ---------------------------------------------------------------------- 事件模式整局复盘
export function renderEventReview(container, payload) {
  const review = payload.finalReview || {};
  const rounds = review.rounds || [];
  const collection = review.collection || { collected: [], missing: [], count: 0, total: 0 };

  container.append(
    el('section', { class: 'hero-card' }, [
      el('p', { class: 'eyebrow', text: `事件模式 · ${review.rounds?.length || rounds.length} 次出手完成 · ${payload.casePackVersion}` }),
      el('div', { class: `hero-return ${dirClass(review.cumulativeReturnPct)}`, text: fmtPct(review.cumulativeReturnPct) }),
      el('p', { class: 'hero-sub', text: `初始资金 ${fmtWan(review.initialEquity)} → 最终权益 ${fmtWan(review.finalEquity)}` }),
      el('p', { class: 'hero-sub', text: `累计盈亏 ${fmtMoney(review.cumulativePnl)} · 图鉴 ${collection.count}/${collection.total}` }),
      el('p', { class: 'hero-sub', text: review.note || '' }),
    ])
  );

  const list = el('div', { class: 'round-list' });
  rounds.forEach((round) => {
    const body = el('div', { class: 'round-body', hidden: true }, [
      el('p', {}, [el('b', { text: `公告 · ${round.eventTypeLabel || '真实公告'}：` }), round.newsTitle]),
      el('p', {}, [el('b', { text: '你的选择：' }), `${round.chosenName}（${round.chosenCode}）${fmtPrice(round.buyPrice)} → ${fmtPrice(round.settlePrice)}，20 日 ${fmtPct(round.returnPct)}，盈亏 ${fmtMoney(round.pnl)}`]),
      el('p', {}, [el('b', { text: '选择对照：' }), `本轮结果最佳为 ${round.bestName}（${fmtPct(round.bestReturnPct)}），与你相差 ${fmtPct(round.diffPct)}`]),
      round.news?.pdfUrl
        ? el('a', { class: 'source-link', href: round.news.pdfUrl, target: '_blank', rel: 'noopener noreferrer', text: '核对本轮公告原文 PDF ↗' })
        : null,
      el('div', { class: 'compare-list' }, round.comparison.map((item) =>
        el('div', { class: `compare-row ${item.isChosen ? 'chosen' : ''} ${item.isBest ? 'best' : ''}` }, [
          el('div', {}, [
            el('div', { class: 'compare-name', text: `${item.name} ${item.code}` }),
            el('div', { class: 'compare-badges' }, [
              item.isChosen ? el('span', { class: 'badge you', text: '你' }) : null,
              item.isBest ? el('span', { class: 'badge best', text: '本轮结果最佳' }) : null,
            ]),
          ]),
          el('div', { class: `compare-ret ${dirClass(item.returnPct)}`, text: fmtPct(item.returnPct) }),
        ])
      )),
      el('p', { class: 'cf-note', text: '「本轮结果最佳」只是同一历史窗口内的事实标签，不等于买前可确定的最优答案。' }),
    ]);
    const head = el('button', { class: 'round-head', type: 'button' }, [
      el('span', { class: 'tl-node', text: `#${round.roundIndex}` }),
      el('span', {}, [
        el('div', { class: 'tl-action', text: `${round.date} · ${round.chosenName}` }),
        el('small', { class: 'muted', text: round.newsTitle }),
      ]),
      el('span', { class: `compare-ret ${dirClass(round.returnPct)}`, text: fmtPct(round.returnPct) }),
    ]);
    head.addEventListener('click', () => {
      body.hidden = !body.hidden;
    });
    list.append(el('div', { class: 'round-item' }, [head, body]));
  });

  container.append(
    el('section', { class: 'panel' }, [
      el('h3', {}, [el('b', { text: '逐轮记录' }), ' · 点击展开三只候选的同期比较']),
      list,
    ])
  );

  container.append(
    el('section', { class: 'panel' }, [
      el('h3', {}, [el('b', { text: '方法图鉴回顾' }), ` · 已收 ${collection.count} / ${collection.total}`]),
      el('div', { class: 'theory-grid' }, [
        ...collection.collected.map((card) =>
          el('div', { class: 'theory-card' }, [
            el('h4', { text: card.name }),
            el('p', {}, [el('b', { text: '适用条件：' }), card.when]),
            el('p', { class: 'trap' }, [el('b', { text: '失效风险：' }), card.risk]),
          ])
        ),
        ...collection.missing.map((card) =>
          el('div', { class: 'theory-card' }, [el('h4', { text: card.name }), el('p', { text: '本局未收下这张方法卡。' })])
        ),
      ]),
    ])
  );

  container.append(el('p', { class: 'disclaimer', text: payload.disclaimer || '' }));
  return null;
}
