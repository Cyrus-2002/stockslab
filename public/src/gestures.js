// 移动端五态手势状态机 + 桌面端滚轮/悬停十字星
// IDLE → PENDING（单指按下，启 260ms 计时）→ PANNING（移动 > 6px）/ CROSSHAIR（长按）
// 双指进入 PINCHING（锚点缩放），播放新段时由控制器调用 chart.scrollToLatest() 回弹跟随。

export function attachGestures(wrap, chart, { onInteract, onCross } = {}) {
  const pointers = new Map();
  let state = 'IDLE';
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastT = 0;
  let velocity = 0;
  let timer = null;
  let pinchDist = 0;
  let pinchSpan = 0;
  let pinchAnchor = 0;
  let glide = null;

  const notify = () => onInteract && onInteract();

  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const localPos = (event) => {
    const rect = wrap.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const stopGlide = () => {
    if (glide) cancelAnimationFrame(glide);
    glide = null;
  };

  const onDown = (event) => {
    notify();
    stopGlide();
    const { x, y } = localPos(event);
    pointers.set(event.pointerId, { x, y });
    if (wrap.setPointerCapture) {
      try { wrap.setPointerCapture(event.pointerId); } catch { /* 忽略 */ }
    }
    if (pointers.size === 1) {
      state = 'PENDING';
      startX = lastX = x;
      startY = y;
      velocity = 0;
      lastT = performance.now();
      clearTimer();
      timer = setTimeout(() => {
        if (state === 'PENDING') {
          state = 'CROSSHAIR';
          chart.setCross(chart.posFromX(x), y);
          if (navigator.vibrate) navigator.vibrate(8);
        }
      }, 260);
    } else if (pointers.size === 2) {
      clearTimer();
      state = 'PINCHING';
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      pinchSpan = chart.span;
      pinchAnchor = chart.posFromX((a.x + b.x) / 2);
      chart.setCross(null);
    }
  };

  const onMove = (event) => {
    const { x, y } = localPos(event);
    if (!pointers.has(event.pointerId)) {
      // 桌面端悬停十字星
      if (event.pointerType === 'mouse' && state === 'IDLE') {
        chart.setCross(chart.posFromX(x), y);
      }
      return;
    }
    pointers.set(event.pointerId, { x, y });

    if (state === 'PINCHING' && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      chart.setSpan((pinchSpan * pinchDist) / dist, pinchAnchor);
      return;
    }

    if (state === 'PENDING') {
      if (Math.abs(x - startX) > 6 || Math.abs(y - startY) > 6) {
        clearTimer();
        state = 'PANNING';
      }
    }

    if (state === 'PANNING') {
      const L = chart.layout();
      const now = performance.now();
      const dx = x - lastX;
      chart.panBy(-dx / L.barW);
      velocity = dx / Math.max(1, now - lastT);
      lastX = x;
      lastT = now;
    } else if (state === 'CROSSHAIR') {
      chart.setCross(chart.posFromX(x), y);
    }
  };

  const onUp = (event) => {
    pointers.delete(event.pointerId);
    clearTimer();
    if (state === 'PANNING') {
      state = 'IDLE';
      // 0.90 惯性滑行
      let v = velocity;
      const step = () => {
        if (Math.abs(v) < 0.05) { glide = null; return; }
        const L = chart.layout();
        chart.panBy((-v * 16) / L.barW);
        v *= 0.9;
        glide = requestAnimationFrame(step);
      };
      glide = requestAnimationFrame(step);
    } else if (state === 'CROSSHAIR') {
      state = 'IDLE';
      chart.setCross(null);
    } else if (state === 'PINCHING' && pointers.size < 2) {
      state = pointers.size === 1 ? 'PENDING' : 'IDLE';
    } else {
      state = 'IDLE';
    }
  };

  const onLeave = (event) => {
    if (event.pointerType === 'mouse' && state === 'IDLE') chart.setCross(null);
  };

  const onWheel = (event) => {
    event.preventDefault();
    notify();
    const { x } = localPos(event);
    const factor = event.deltaY > 0 ? 1.12 : 0.89;
    chart.setSpan(chart.span * factor, chart.posFromX(x));
  };

  const onDblClick = () => {
    chart.setSpan(chart.opts.defaultSpan || 42);
    chart.scrollToLatest(true);
  };

  wrap.addEventListener('pointerdown', onDown);
  wrap.addEventListener('pointermove', onMove);
  wrap.addEventListener('pointerup', onUp);
  wrap.addEventListener('pointercancel', onUp);
  wrap.addEventListener('pointerleave', onLeave);
  wrap.addEventListener('wheel', onWheel, { passive: false });
  wrap.addEventListener('dblclick', onDblClick);
  wrap.addEventListener('contextmenu', (e) => e.preventDefault());

  return () => {
    clearTimer();
    stopGlide();
    wrap.removeEventListener('pointerdown', onDown);
    wrap.removeEventListener('pointermove', onMove);
    wrap.removeEventListener('pointerup', onUp);
    wrap.removeEventListener('pointercancel', onUp);
    wrap.removeEventListener('pointerleave', onLeave);
    wrap.removeEventListener('wheel', onWheel);
    wrap.removeEventListener('dblclick', onDblClick);
  };
}
