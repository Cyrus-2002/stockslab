// 可种子化伪随机数发生器（mulberry32 + Box-Muller 正态分布）
export function createRng(seed) {
  let state = (Number(seed) >>> 0) || 0x9e3779b9;
  let spare = null;

  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const normal = () => {
    if (spare !== null) {
      const value = spare;
      spare = null;
      return value;
    }
    let u = 0;
    let v = 0;
    while (u === 0) u = next();
    while (v === 0) v = next();
    const mag = Math.sqrt(-2.0 * Math.log(u));
    spare = mag * Math.sin(2 * Math.PI * v);
    return mag * Math.cos(2 * Math.PI * v);
  };

  const uniform = (a, b) => a + (b - a) * next();
  const int = (a, b) => a + Math.floor(next() * (b - a + 1));
  const pick = (arr) => arr[Math.floor(next() * arr.length)];
  const chance = (p) => next() < p;

  const weightedIndex = (weights) => {
    const total = weights.reduce((sum, w) => sum + Math.max(0, w), 0);
    if (!(total > 0)) return 0;
    let roll = next() * total;
    for (let i = 0; i < weights.length; i += 1) {
      roll -= Math.max(0, weights[i]);
      if (roll <= 0) return i;
    }
    return weights.length - 1;
  };

  return { next, normal, uniform, int, pick, chance, weightedIndex };
}

export function round2(value) {
  return Math.floor(Number(value) * 100 + 0.5) / 100;
}

export function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

export function softmax(scores, tau = 1.2) {
  const max = Math.max(...scores);
  const exps = scores.map((s) => Math.exp((s - max) / tau));
  const total = exps.reduce((a, b) => a + b, 0);
  if (!Number.isFinite(total) || total <= 0) return scores.map(() => 1 / scores.length);
  return exps.map((e) => e / total);
}
