(() => {
  const services = [
    [
      '模型组',
      'ctx.llm',
      '主循环把消息交给模型组。模型组查找已登记的适配器，把请求发往 DeepSeek 或离线模型。',
    ],
    [
      '工具组',
      'ctx.tools',
      '主循环询问有哪些工具可用。时钟插件在这里登记 get_time，工具组根据名字找到并执行它。',
    ],
    [
      '会话组',
      'ctx.sessions',
      '会话组保留消息和工具结果。模型第二次收到请求时，就能读到刚才查询出的时间。',
    ],
  ];
  const cases = [
    [
      '全部运行',
      ['已登记', '运行中', '运行中', '运行中'],
      '时钟已登记，工具服务可用。主循环和网页入口都能处理新请求。',
    ],
    [
      '卸载时钟',
      ['已卸载', '运行中', '运行中', '运行中'],
      '只撤销了 get_time 的登记。网页仍能对话，主循环也可以调用其他工具。',
    ],
    [
      '卸载工具服务',
      ['等待依赖', '已卸载', '等待依赖', '等待依赖'],
      '时钟和主循环都在等 tools。主循环停止后，网页入口因缺少 agentLoop 也进入等待。选择“全部运行”可以恢复。',
    ],
  ];
  function lab(el) {
    const first = el.dataset.lab === 'services';
    el.className = 'lab';
    el.innerHTML =
      '<div class="lab-top"><strong>' +
      (first ? 'Agent 的分工' : '插件状态模拟') +
      '</strong><small>' +
      (first ? '点选部门查看职责' : '切换场景观察依赖') +
      '</small></div>' +
      (first
        ? '<div class="lab-grid"><div class="hub">主循环<small>Agent Loop</small></div><div class="wires" aria-hidden="true"></div>' +
          services
            .map(([label, s]) => '<button>' + label + '<small>' + s + '</small></button>')
            .join('') +
          '</div>'
        : '<div class="lab-switches">' +
          cases.map(([label]) => '<button>' + label + '</button>').join('') +
          '</div><div class="states"></div>') +
      '<div class="caption" aria-live="polite"></div>';
    const buttons = [...el.querySelectorAll('button')];
    function pick(i) {
      buttons.forEach((btn, j) => btn.setAttribute('aria-pressed', String(i === j)));
      el.querySelector('.caption').textContent = (first ? services : cases)[i][2];
      if (!first)
        el.querySelector('.states').innerHTML = ['时钟插件', '工具服务', '主循环', '网页入口']
          .map((name, j) => {
            const status = cases[i][1][j];
            return (
              '<div class="' +
              (status === '已卸载' ? 'off' : status === '等待依赖' ? 'wait' : '') +
              '">' +
              name +
              '<small>' +
              status +
              '</small></div>'
            );
          })
          .join('');
    }
    buttons.forEach((btn, i) => (btn.onclick = () => pick(i)));
    pick(0);
  }
  let lastArticle = null,
    release = () => {};
  function mount() {
    const article = document.querySelector('article');
    if (article === lastArticle) return;
    release();
    lastArticle = article;
    if (!article) return;
    const wrap = article.closest('.reading'),
      toc = [...wrap.querySelectorAll('.toc a')];
    const headings = [...article.querySelectorAll('.prose h2,.prose h3')];
    const progress = document.querySelector('.reading-progress');
    function update() {
      const y = document.querySelector('header').offsetHeight + 30;
      let at = headings.reduce((v, h, k) => (h.getBoundingClientRect().top <= y ? k : v), 0);
      const fraction = Math.min(
        1,
        scrollY / Math.max(1, document.documentElement.scrollHeight - innerHeight),
      );
      if (fraction >= 0.999) at = headings.length - 1;
      toc.forEach((a, i) => {
        if (i === at) a.setAttribute('aria-current', 'location');
        else a.removeAttribute('aria-current');
      });
      progress.style.transform = 'scaleX(' + fraction + ')';
    }
    const list = wrap.querySelector('.lesson-links');
    const currentLesson = list?.querySelector('[aria-current="page"]');
    if (list && currentLesson) {
      const top = currentLesson.getBoundingClientRect().top - list.getBoundingClientRect().top;
      if (top < 0 || top + currentLesson.offsetHeight > list.clientHeight) {
        const item = currentLesson.previousElementSibling || currentLesson;
        list.scrollTop = item.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
      }
    }
    const clean = new AbortController();
    release = () => clean.abort();
    for (const name of ['scroll', 'resize'])
      window.addEventListener(name, update, { passive: true, signal: clean.signal });
    article.addEventListener('toggle', update, { capture: true, signal: clean.signal });
    for (const el of article.querySelectorAll('[data-lab]')) lab(el);
    const buttons = [...article.querySelectorAll('[data-size]')];
    let size = 0;
    try {
      size = Number(localStorage.getItem('mo-size')) || 0;
    } catch {}
    function resize(delta) {
      size = Math.min(3, Math.max(-1, size + delta));
      if (size === 0) article.style.removeProperty('--reading-size');
      else article.style.setProperty('--reading-size', 1.125 + size * 0.14 + 'rem');
      buttons.forEach((b) => (b.disabled = b.dataset.size === '1' ? size === 3 : size === -1));
      try {
        localStorage.setItem('mo-size', String(size));
      } catch {}
      update();
    }
    buttons.forEach((b) => (b.onclick = () => resize(Number(b.dataset.size))));
    resize(0);
    for (const link of article.querySelectorAll('.compact-toc a')) {
      link.onclick = () => {
        link.closest('details').open = false;
      };
    }
    for (const pre of article.querySelectorAll('pre')) {
      const copy = document.createElement('button');
      copy.textContent = '复制';
      copy.className = 'copy';
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(pre.querySelector('code').textContent);
          copy.textContent = '已复制';
        } catch {
          copy.textContent = '请手动复制';
        }
        setTimeout(() => (copy.textContent = '复制'), 1800);
      };
      pre.prepend(copy);
    }
  }
  window.addEventListener('mo-page', mount);
  mount();
})();
