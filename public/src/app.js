// 应用入口：首页、设置抽屉、理论速查、战绩与恢复检测
import { api } from './api.js';
import { el, clearNode, fmtMoney, fmtPct, fmtWan, dirClass } from './format.js';
import {
  settings,
  saveSettings,
  applyColorScheme,
  toast,
  confirmDialog,
  openDrawer,
  closeDrawers,
  registerDrawer,
  bindSeg,
  bindDrawerClose,
  bindViewportHeight,
  showView,
} from './ui.js';
import { techGame } from './tech.js?v=20261205-audit';
import { eventGame } from './event.js?v=20261205-event-ui';
import { openReview, renderTechReview, renderEventReview, closeReview } from './review.js?v=20261205-event-ui';

const $ = (id) => document.getElementById(id);

const HINTS = {
  mode: {
    hint: '标准提示模式会显示均线、支撑阻力与通俗技术提示条。',
    blind: '盲测挑战只显示裸 K 线与成交量，隐藏提示条与叠加指标（工具栏仍可手动切换）。',
  },
  source: {
    auto: '综合随机：以六大经典剧本为主；已导入历史数据时会小概率混入真实历史匿名回放。',
    procedural: '经典剧本：从六大经典技术剧本中随机抽取，并自动排除最近两局用过的剧本。',
    historical: '历史回放：随机截取一段真实历史日 K 并彻底脱敏，复盘时揭晓真实标的与年份区间。',
  },
  op: {
    classic: '经典一键全仓：空仓红底【全仓买入】，持仓金底【全仓卖出】，拇指一次点击完成决策。',
    batch: '专业分批：解锁 25% / 50% / 100% 仓位，可加仓与分批减仓。',
  },
};

let theoriesCache = null;
let methodsCache = null;
let healthCache = null;

const SHORT_LABELS = {
  mode: { hint: '标准提示', blind: '盲测挑战' },
  source: { auto: '综合随机', procedural: '经典剧本', historical: '历史回放' },
  op: { classic: '经典全仓', batch: '专业分批' },
};

function updateConfigHint() {
  const parts = [HINTS.mode[settings.mode], HINTS.source[settings.source], HINTS.op[settings.op]];
  $('cfg-hint').textContent = parts.join(' ');
  $('cfg-summary').textContent = [
    SHORT_LABELS.mode[settings.mode],
    SHORT_LABELS.source[settings.source],
    SHORT_LABELS.op[settings.op],
  ].join(' · ');
}

function syncHomeConfig() {
  const set = (id, value) =>
    $(id).querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.value === String(value)));
  set('cfg-mode', settings.mode);
  set('cfg-source', settings.source);
  set('cfg-color', settings.color);
  set('cfg-op', settings.op);
  const histBtn = $('cfg-source-hist');
  if (healthCache && !healthCache.historicalAvailable) {
    histBtn.disabled = true;
    histBtn.title = '尚未导入历史日 K，运行 import_csv.py 后可用';
    histBtn.classList.add('disabled');
  } else {
    histBtn.disabled = false;
    histBtn.classList.remove('disabled');
  }
  updateConfigHint();
}

// ------------------------------------------------------------------ 抽屉渲染
function renderSettingsDrawer() {
  const bind = (id, key, transform = (v) => v) =>
    bindSeg(id, {
      onChange: (value) => {
        saveSettings({ [key]: transform(value) });
        syncHomeConfig();
        techGame.applySettingsChange();
      },
    });
  bind('set-mode', 'mode').sync(settings.mode);
  bind('set-color', 'color').sync(settings.color);
  bind('set-op', 'op').sync(settings.op);
  bind('set-speed', 'speed').sync(settings.speed);
  bind('set-fees', 'fees', (v) => v === 'on').sync(settings.fees ? 'on' : 'off');
  bindSeg('set-overlays', {
    multi: true,
    onChange: (values) => {
      saveSettings({
        overlays: {
          ma: values.includes('ma'),
          ma60: values.includes('ma60'),
          boll: values.includes('boll'),
          sr: values.includes('sr'),
        },
      });
      techGame.applySettingsChange();
    },
  }).sync(Object.entries(settings.overlays).filter(([, on]) => on).map(([k]) => k));
}

async function renderTheoriesDrawer(opts = {}) {
  const body = $('theories-body');
  clearNode(body);
  body.append(el('p', { class: 'principle-box', text: '外部环境是因，技术信号是观察，用户决策是果：指标描述已经发生的价格行为，不构成对未来的预测。' }));

  if (opts.focus === 'methods') {
    try {
      methodsCache = methodsCache || (await api.eventMethods());
      body.append(el('h4', { class: 'drawer-group', text: '事件模式方法卡' }));
      const wrap = el('div', { class: 'theory-list' });
      methodsCache.cards.forEach((card) =>
        wrap.append(
          el('div', { class: 'theory-item' }, [
            el('h4', { text: `${card.id} · ${card.name}` }),
            el('p', {}, [el('b', { text: '适用条件：' }), card.when]),
            el('p', {}, [el('b', { text: '失效风险：' }), card.risk]),
          ])
        )
      );
      body.append(wrap);
      body.append(el('p', { class: 'config-hint', text: methodsCache.notice }));
    } catch {
      /* 方法卡加载失败不影响理论速查 */
    }
  }

  if (!theoriesCache) {
    try {
      theoriesCache = await api.theories();
    } catch (err) {
      body.append(el('p', { class: 'config-hint', text: err.message || '理论词典加载失败' }));
      return;
    }
  }

  const focusId = opts.focus;
  if (opts.focus === 'env' || !focusId) {
    body.append(el('h4', { text: '市场环境（因）' }));
    const envList = el('div', { class: 'theory-list' });
    theoriesCache.envCards.forEach((card) =>
      envList.append(
        el('div', { class: 'theory-item', id: `theory-${card.id}` }, [
          el('h4', { text: card.title }),
          el('p', {}, [el('b', { text: '通俗定义：' }), card.plainDef]),
          el('p', {}, [el('b', { text: '判定规则：' }), card.keyRule]),
          el('p', {}, [el('b', { text: '常见陷阱：' }), card.trap]),
          el('p', {}, [el('b', { text: '失效条件：' }), card.invalidation]),
        ])
      )
    );
    body.append(envList);
  }

  body.append(el('h4', { text: '技术信号（观察）' }));
  const list = el('div', { class: 'theory-list' });
  theoriesCache.theories.forEach((theory) =>
    list.append(
      el('div', { class: 'theory-item', id: `theory-${theory.id}` }, [
        el('h4', { text: theory.title }),
        el('p', {}, [el('b', { text: '通俗定义：' }), theory.plainDef]),
        el('p', {}, [el('b', { text: '判定规则：' }), theory.keyRule]),
        el('p', {}, [el('b', { text: '常见陷阱：' }), theory.trap]),
        el('p', {}, [el('b', { text: '失效条件：' }), theory.invalidation]),
        el('p', {}, [el('b', { text: '环境提醒：' }), theory.envNote]),
      ])
    )
  );
  body.append(list);

  if (focusId && focusId !== 'env' && focusId !== 'methods') {
    const node = $(`theory-${focusId}`);
    if (node) {
      node.style.borderColor = 'rgba(245,158,11,0.6)';
      requestAnimationFrame(() => node.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    }
  }
}

async function fetchMethods() {
  return api.eventMethods();
}

async function renderHistoryDrawer() {
  const body = $('history-body');
  clearNode(body);
  try {
    const [stats, history] = await Promise.all([api.stats(), api.history()]);
    body.append(
      el('div', { class: 'stat-grid' }, [
        statCell('技术模式局数', `${stats.tech.games}`),
        statCell('平均收益率', stats.tech.avgReturnPct === null ? '—' : fmtPct(stats.tech.avgReturnPct)),
        statCell('平均 Alpha', stats.tech.avgAlphaPct === null ? '—' : fmtPct(stats.tech.avgAlphaPct)),
        statCell('最佳得分', stats.tech.bestScore === null ? '—' : `${stats.tech.bestScore}`),
        statCell('事件模式局数', `${stats.event.games}`),
        statCell('事件模式均收益', stats.event.avgReturnPct === null ? '—' : fmtPct(stats.event.avgReturnPct)),
      ])
    );
    body.append(el('p', { class: 'config-hint', text: stats.note }));
    if (!history.items.length) {
      body.append(el('p', { class: 'config-hint', text: '还没有战绩，先完成一局训练吧。' }));
      return;
    }
    const list = el('div', { class: 'history-list' });
    history.items.forEach((item) => {
      const isTech = item.kind === 'tech';
      const title = isTech
        ? `${item.stockAlias || '技术对局'} · ${item.grade ? `${item.grade} 级 ${item.score} 分` : `节点 ${item.nodeIndex}/10`}`
        : `事件训练 · 第 ${item.roundIndex}/10 次出手`;
      const value = isTech
        ? item.totalReturnPct === null || item.totalReturnPct === undefined
          ? '进行中'
          : fmtPct(item.totalReturnPct)
        : fmtPct(item.totalReturnPct || 0);
      const row = el('button', { class: 'history-item', type: 'button' }, [
        el('div', {}, [el('div', { text: title }), el('small', { text: `${item.status} · ${(item.createdAt || '').slice(0, 16).replace('T', ' ')}` })]),
        el('div', { class: `num ${dirClass(parseFloat(value))}`, text: value }),
      ]);
      row.addEventListener('click', () => openHistoryItem(item));
      list.append(row);
    });
    body.append(list);
  } catch (err) {
    body.append(el('p', { class: 'config-hint', text: err.message || '战绩加载失败' }));
  }
}

function statCell(label, value) {
  return el('div', { class: 'stat-cell' }, [el('small', { text: label }), el('div', { class: 'stat-v', text: value })]);
}

async function openHistoryItem(item) {
  closeDrawers();
  try {
    if (item.kind === 'tech') {
      const payload = await api.getGame(item.gameId);
      if (payload.status === 'REVIEW') {
        openReview({
          title: '技术模式复盘',
          build: (container) => renderTechReview(container, payload),
          onAgain: () => techGame.startNew(),
          onMode: () => showView('home'),
        });
      } else {
        await techGame.resume(item.gameId);
      }
    } else {
      const payload = await api.getEventGame(item.gameId);
      if (payload.phase === 'FINAL_REVIEW') {
        openReview({
          title: '事件模式整局复盘',
          build: (container) => renderEventReview(container, payload),
          onAgain: () => eventGame.startNew(),
          onMode: () => showView('home'),
        });
      } else {
        await eventGame.resume(item.gameId);
      }
    }
  } catch (err) {
    toast(err.message || '打开对局失败', 'error');
  }
}

// ------------------------------------------------------------------ 恢复检测
async function refreshResume() {
  try {
    const [tech, event] = await Promise.all([api.activeGame(), api.activeEventGame()]);
    const techBtn = $('btn-resume-tech');
    if (tech.active) {
      techBtn.hidden = false;
      techBtn.textContent = `继续上次对局（节点 ${tech.active.nodeIndex}/${tech.active.totalNodes}）`;
      techBtn.onclick = () => techGame.resume(tech.active.gameId);
      $('btn-start-tech').textContent = '新开一局';
    } else {
      techBtn.hidden = true;
      $('btn-start-tech').textContent = '开始训练';
    }
    const eventBtn = $('btn-resume-event');
    const restartBtn = $('btn-restart-event');
    if (event.active) {
      eventBtn.hidden = false;
      const label = event.active.phase === 'ROUND_REVIEW' ? '继续本轮复盘' : `继续第 ${event.active.roundIndex} 次出手`;
      eventBtn.textContent = label;
      eventBtn.onclick = () => eventGame.resume(event.active.gameId);
      restartBtn.hidden = false;
      $('btn-start-event').textContent = '新开一局';
    } else {
      eventBtn.hidden = true;
      restartBtn.hidden = true;
      $('btn-start-event').textContent = '开始训练';
    }
  } catch {
    /* 恢复检测失败不阻塞首页 */
  }
}

// ------------------------------------------------------------------ 启动
async function bootstrap() {
  applyColorScheme();
  bindViewportHeight();
  bindDrawerClose();
  registerDrawer('drawer-settings', renderSettingsDrawer);
  registerDrawer('drawer-theories', renderTheoriesDrawer);
  registerDrawer('drawer-history', renderHistoryDrawer);

  bindSeg('cfg-mode', { onChange: (v) => { saveSettings({ mode: v }); syncHomeConfig(); } });
  bindSeg('cfg-source', {
    onChange: (v) => {
      if (v === 'historical' && healthCache && !healthCache.historicalAvailable) {
        toast('尚未导入历史日 K，请先运行 import_csv.py', 'error');
        syncHomeConfig();
        return;
      }
      saveSettings({ source: v });
      syncHomeConfig();
    },
  });
  bindSeg('cfg-color', { onChange: (v) => { saveSettings({ color: v }); syncHomeConfig(); techGame.applySettingsChange(); } });
  bindSeg('cfg-op', { onChange: (v) => { saveSettings({ op: v }); syncHomeConfig(); techGame.applySettingsChange(); } });

  $('btn-start-tech').addEventListener('click', () => techGame.startNew());
  $('btn-start-event').addEventListener('click', () => eventGame.startNew());
  $('btn-restart-event').addEventListener('click', () => eventGame.restart());
  $('btn-home-theories').addEventListener('click', () => openDrawer('drawer-theories'));
  $('btn-home-history').addEventListener('click', () => openDrawer('drawer-history'));
  $('btn-home-settings').addEventListener('click', () => openDrawer('drawer-settings'));
  $('btn-clear-history').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '清空本机战绩？',
      text: '将删除本机保存的全部对局与统计，无法恢复。',
      confirmText: '清空',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    try {
      const resp = await api.clearHistory();
      toast(`已清空 ${resp.deleted} 条战绩`);
      closeDrawers();
      refreshResume();
    } catch (err) {
      toast(err.message || '清空失败', 'error');
    }
  });

  techGame.init();
  eventGame.init();
  techGame.onLeave = () => refreshResume();
  eventGame.onLeave = () => refreshResume();

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshResume();
  });

  syncHomeConfig();
  try {
    healthCache = await api.health();
    if (healthCache.caseCount) {
      $('event-data-count').textContent = `${healthCache.caseCount} 个真实公告案例 · 每局抽 10 个`;
    }
    if (healthCache.historicalSeriesCount) {
      $('cfg-source-hist').textContent = `历史回放 · ${healthCache.historicalSeriesCount} 只`;
    }
  } catch {
    healthCache = null;
  }
  syncHomeConfig();
  await refreshResume();
}

bootstrap();
