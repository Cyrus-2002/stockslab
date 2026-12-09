// 共享 UI 能力：设置持久化、主题、提示、确认框、抽屉、视图切换
import { el, clearNode } from './format.js';

const SETTINGS_KEY = 'pgl_settings_v1';

const DEFAULTS = {
  mode: 'hint',
  source: 'auto',
  color: 'cn',
  op: 'classic',
  overlays: { ma: true, ma60: false, boll: false, sr: true },
  sub: 'vol',
  speed: '1x',
  fees: true,
  gestureTipSeen: false,
};

function load() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return structuredClone(DEFAULTS);
    const parsed = JSON.parse(raw);
    return Object.assign(structuredClone(DEFAULTS), parsed, {
      overlays: Object.assign({}, DEFAULTS.overlays, parsed.overlays || {}),
    });
  } catch {
    return structuredClone(DEFAULTS);
  }
}

export const settings = load();

export function saveSettings(patch) {
  Object.assign(settings, patch);
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* 隐私模式下忽略写入失败 */
  }
  applyColorScheme();
  return settings;
}

export function applyColorScheme() {
  document.documentElement.setAttribute('data-color-scheme', settings.color === 'intl' ? 'intl' : 'cn');
}

// ------------------------------------------------------------------ 提示
export function toast(text, kind = 'info', ms = 2400) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const node = el('div', { class: `toast ${kind === 'error' ? 'error' : ''}`, text });
  root.append(node);
  setTimeout(() => {
    node.style.opacity = '0';
    node.style.transition = 'opacity .2s';
    setTimeout(() => node.remove(), 220);
  }, ms);
}

// ------------------------------------------------------------------ 确认框（自绘，绝不使用 alert/confirm）
export function confirmDialog({ title, text, confirmText = '确认', cancelText = '取消', danger = false }) {
  const root = document.getElementById('modal-root');
  return new Promise((resolve) => {
    clearNode(root);
    const close = (value) => {
      root.hidden = true;
      clearNode(root);
      resolve(value);
    };
    const card = el('div', { class: 'modal-card' }, [
      el('h3', { text: title }),
      el('p', { text }),
      el('div', { class: 'modal-actions' }, [
        el('button', { class: 'btn ghost', type: 'button', text: cancelText, onclick: () => close(false) }),
        el('button', {
          class: `btn ${danger ? 'danger' : 'primary'}`,
          type: 'button',
          text: confirmText,
          onclick: () => close(true),
        }),
      ]),
    ]);
    root.append(card);
    root.hidden = false;
  });
}

// ------------------------------------------------------------------ 抽屉
let drawerCleanup = null;
const drawerRenderers = {};

export function registerDrawer(id, renderer) {
  drawerRenderers[id] = renderer;
}

export function openDrawer(id, opts = {}) {
  closeDrawers();
  const drawer = document.getElementById(id);
  const backdrop = document.getElementById('drawer-backdrop');
  if (!drawer || !backdrop) return;
  drawer.hidden = false;
  backdrop.hidden = false;
  if (drawerRenderers[id]) drawerRenderers[id](opts);
  drawerCleanup = opts.onClose || null;
}

export function closeDrawers() {
  for (const id of ['drawer-settings', 'drawer-theories', 'drawer-history']) {
    const node = document.getElementById(id);
    if (node) node.hidden = true;
  }
  const backdrop = document.getElementById('drawer-backdrop');
  if (backdrop) backdrop.hidden = true;
  if (drawerCleanup) {
    const fn = drawerCleanup;
    drawerCleanup = null;
    fn();
  }
}

export function isDrawerOpen() {
  const backdrop = document.getElementById('drawer-backdrop');
  return backdrop && !backdrop.hidden;
}

export function isModalOpen() {
  const root = document.getElementById('modal-root');
  return root && !root.hidden;
}

// ------------------------------------------------------------------ 视图
export function showView(name) {
  for (const id of ['view-home', 'view-tech', 'view-event']) {
    const node = document.getElementById(id);
    if (node) node.hidden = id !== `view-${name}`;
  }
  document.documentElement.dataset.view = name;
}

// ------------------------------------------------------------------ 分段控件
export function bindSeg(containerId, { multi = false, onChange } = {}) {
  const container = document.getElementById(containerId);
  if (!container) return { sync() {} };
  const buttons = [...container.querySelectorAll('button')];
  const sync = (value) => {
    if (multi) {
      buttons.forEach((b) => b.classList.toggle('on', Array.isArray(value) && value.includes(b.dataset.value)));
    } else {
      buttons.forEach((b) => b.classList.toggle('on', b.dataset.value === String(value)));
    }
  };
  buttons.forEach((button) => {
    button.addEventListener('click', () => {
      if (multi) {
        const current = buttons.filter((b) => b.classList.contains('on')).map((b) => b.dataset.value);
        const next = current.includes(button.dataset.value)
          ? current.filter((v) => v !== button.dataset.value)
          : [...current, button.dataset.value];
        sync(next);
        onChange && onChange(next);
      } else {
        sync(button.dataset.value);
        onChange && onChange(button.dataset.value);
      }
    });
  });
  return { sync };
}

export function bindDrawerClose() {
  document.querySelectorAll('[data-close-drawer]').forEach((button) =>
    button.addEventListener('click', () => closeDrawers())
  );
  const backdrop = document.getElementById('drawer-backdrop');
  if (backdrop) backdrop.addEventListener('click', () => closeDrawers());
}

// ------------------------------------------------------------------ 视口高度回退（微信内置浏览器等）
export function bindViewportHeight() {
  const apply = () => {
    const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    document.documentElement.style.setProperty('--app-h', `${Math.round(h)}px`);
  };
  apply();
  window.addEventListener('resize', apply);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', apply);
}
