// 通用格式化与 DOM 小工具

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const fmtPrice = (v) => (Number.isFinite(+v) ? (+v).toFixed(2) : '—');

export const fmtMoney = (v, digits = 2) => {
  const n = +v;
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n).toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (n < 0 ? '-' : '') + '¥' + abs;
};

export const fmtSigned = (v, digits = 2, suffix = '') => {
  const n = +v;
  if (!Number.isFinite(n)) return '—';
  const body = Math.abs(n).toFixed(digits);
  if (Number(n) === 0) return '0.00' + suffix;
  return (n > 0 ? '+' : '-') + body + suffix;
};

export const fmtPct = (v, digits = 2) => fmtSigned(v, digits, '%');

export const fmtWan = (v) => {
  const n = +v;
  if (!Number.isFinite(n)) return '—';
  return (n / 10000).toFixed(2) + ' 万';
};

export const dirClass = (v) => (+v > 0 ? 'up' : +v < 0 ? 'down' : '');

export const uid = () => {
  if (globalThis.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
};

export const el = (tag, attrs = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
};

export const clearNode = (node) => {
  while (node.firstChild) node.removeChild(node.firstChild);
};

export const escapeHtml = (text) =>
  String(text).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
