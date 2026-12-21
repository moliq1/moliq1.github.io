// Project a sampled height field. Paint from back to front to hide the far slopes.
(() => {
  const c = document.querySelector('#terrain'),
    ctx = c.getContext('2d'),
    toggle = document.querySelector('#motion');
  if (!ctx) {
    toggle.hidden = true;
    return;
  }
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let running = !motion.matches,
    visible = true,
    frame = 0,
    phase = 0,
    last = 0,
    width = 0,
    height = 0;
  const cols = 164,
    rows = 92;
  const grid = Array.from({ length: rows + 1 }, () => new Float32Array((cols + 1) * 2));
  function draw() {
    if (!width || !height) return;
    const dark = document.documentElement.dataset.theme === 'dark';
    const ink = dark ? '126,165,255' : '32,83,235';
    const paper = dark ? '#10151f' : '#ffffff';
    ctx.setTransform(width / 660, 0, 0, height / 420, 0, 0);
    ctx.clearRect(0, 0, 660, 420);
    const line = (x, y, X, Y) => {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(X, Y);
      ctx.stroke();
    };
    const dot = (x, y, r) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    };
    const cloud = (color, alpha) => 'rgba(' + color + ',' + alpha + ')';
    ctx.strokeStyle = cloud(ink, 0.22);
    ctx.lineWidth = 0.8;
    for (const [x, y] of [
      [94, 91],
      [571, 70],
      [595, 325],
      [120, 370],
      [330, 47],
    ]) {
      line(x - 4, y, x + 4, y);
      line(x, y - 4, x, y + 4);
    }
    const a = Math.sin(phase),
      b = Math.cos(phase * 0.7);
    let summit = 420,
      peakX = 0;
    for (let j = 0; j <= rows; j++) {
      const row = grid[j],
        v = j / rows,
        z = 2 * v - 1;
      for (let i = 0; i <= cols; i++) {
        const u = i / cols,
          x = u * 2 - 1;
        const sx = 330 + 253 * x + 82 * z;
        const h =
          176 * Math.exp(-((x - 0.16 - 0.07 * a) ** 2 * 8.8 + (z + 0.22) ** 2 * 6.2)) +
          93 * Math.exp(-((x + 0.58) ** 2 * 10 + (z + 0.08 + 0.08 * b) ** 2 * 7)) +
          90 * Math.exp(-((x - 0.58) ** 2 * 13 + (z - 0.51) ** 2 * 7)) -
          41 * Math.exp(-((x + 0.23) ** 2 * 14 + (z - 0.29) ** 2 * 9)) +
          11 * Math.sin(7 * x + 3 * z + phase * 0.7) * Math.cos(z * 3 + phase * 0.6);
        const sy = 253 + 89 * z - 28 * x - h;
        row[i * 2] = sx;
        row[i * 2 + 1] = sy;
        if (sy < summit) {
          summit = sy;
          peakX = sx;
        }
      }
    }
    for (let j = 0; j <= rows; j++) {
      const row = grid[j],
        prev = grid[j - 1],
        v = j / rows;
      if (j) {
        ctx.beginPath();
        for (let i = 0; i <= cols; i++) ctx.lineTo(row[2 * i], row[2 * i + 1]);
        ctx.lineTo(row[2 * cols], 415);
        ctx.lineTo(row[0], 415);
        ctx.closePath();
        ctx.fillStyle = paper;
        ctx.fill();
        ctx.beginPath();
        for (let i = 0; i <= cols; i += 2) {
          ctx.moveTo(row[2 * i], row[2 * i + 1]);
          ctx.lineTo(prev[2 * i], prev[2 * i + 1]);
        }
        ctx.lineWidth = 0.62;
        ctx.strokeStyle = cloud(ink, 0.37);
        ctx.stroke();
      }
      ctx.beginPath();
      for (let i = 0; i <= cols; i++) ctx.lineTo(row[2 * i], row[2 * i + 1]);
      ctx.strokeStyle = cloud(ink, j % 4 === 0 ? 0.78 : 0.54);
      ctx.lineWidth = j % 4 === 0 ? 0.85 : 0.57;
      ctx.stroke();
      ctx.fillStyle = cloud(ink, 0.94);
      ctx.beginPath();
      for (let i = 0; i <= cols; i++) {
        const r = i % 8 === 0 && j % 8 === 0 ? 1.32 : 0.87;
        ctx.moveTo(row[i * 2] + r, row[i * 2 + 1]);
        ctx.arc(row[i * 2], row[i * 2 + 1], r, 0, Math.PI * 2);
      }
      ctx.fill();
    }
    ctx.fillStyle = cloud(ink, 0.96);
    ctx.strokeStyle = cloud(ink, 0.6);
    ctx.lineWidth = 1;
    dot(peakX, summit, 3.7);
    ctx.beginPath();
    ctx.moveTo(peakX, summit);
    ctx.lineTo(peakX + 29, summit - 29);
    ctx.lineTo(peakX + 64, summit - 29);
    ctx.stroke();
    ctx.font = 'italic 18px Georgia, serif';
    ctx.fillText('f (x, y)', peakX + 70, summit - 24);
    ctx.setLineDash([3, 4]);
    line(206, 240, 206, 118);
    line(490, 285, 490, 166);
    ctx.setLineDash([]);
    for (const [x, y] of [
      [206, 118],
      [490, 166],
    ]) {
      ctx.fillStyle = cloud(ink, 0.15);
      dot(x, y, 8);
      ctx.fillStyle = cloud(ink, 0.98);
      dot(x, y, 3.5);
    }
  }
  function resize() {
    const d = Math.min(2.5, Math.max(1.6, devicePixelRatio));
    width = c.width = Math.round(c.clientWidth * d);
    height = c.height = Math.round(c.clientHeight * d);
    draw();
  }
  function tick(t) {
    if (t - last > 48) {
      phase += Math.min(85, t - last) * 0.00052;
      last = t;
      draw();
    }
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    cancelAnimationFrame(frame);
    toggle.dataset.paused = String(!running);
    toggle.title = running ? '暂停曲面动画' : '播放曲面动画';
    toggle.setAttribute('aria-label', toggle.title);
    if (visible && running && !document.hidden) frame = requestAnimationFrame(tick);
  }
  toggle.onclick = () => {
    running = !running;
    sync();
  };
  motion.onchange = () => {
    running = !motion.matches;
    sync();
  };
  new MutationObserver(draw).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
  new ResizeObserver(resize).observe(c);
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    sync();
  }).observe(c);
  document.addEventListener('visibilitychange', sync);
  resize();
  sync();
})();
