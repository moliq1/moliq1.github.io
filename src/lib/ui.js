(() => {
  const $ = (s) => document.querySelector(s),
    all = (s) => Array.from(document.querySelectorAll(s));
  const { index, series, topics } = JSON.parse($('#catalog').textContent);
  const offline = document.body.hasAttribute('data-offline');
  const root = $('[data-nav=home]').getAttribute('href');
  const theme = $('#theme');
  // Honor bookmarks from the first version of the site.
  if (!offline && document.body.dataset.section === 'home') {
    function redirectLegacy() {
      const [section, id] = location.hash.slice(1).split('/');
      if (section === 'archive' && series.some(t => t.id === id))
        location.replace(root + 'topics/' + id + '/');
      else if (['topics', 'archive', 'about'].includes(section))
        location.replace(root + section + '/');
    }
    redirectLegacy();
    window.addEventListener('hashchange', redirectLegacy);
  }
  for (const toggle of all('.expand')) {
    const item = toggle.parentElement;
    const menu = item.querySelector('.menu');
    let pinned = false;
    function reveal(open) {
      if (!open) pinned = false;
      menu.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      if (open) {
        const x = item.getBoundingClientRect().left;
        menu.style.left = Math.max(8, Math.min(x - 12, innerWidth - menu.offsetWidth - 8)) + 'px';
      }
    }
    item.onpointerenter = e => { if (e.pointerType === 'mouse') reveal(true); };
    item.onpointerleave = e => { if (e.pointerType === 'mouse' && !item.contains(document.activeElement)) reveal(false); };
    toggle.onclick = () => {
      pinned = !pinned;
      reveal(pinned);
    };
    item.onfocusout = e => { if (!item.contains(e.relatedTarget)) reveal(false); };
    document.addEventListener('click', e => {
      if (!item.contains(e.target) || e.target.closest('a')) reveal(false);
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !menu.hidden) {
        if (item.contains(document.activeElement)) toggle.focus();
        reveal(false);
      }
    });
    window.addEventListener('resize', () => reveal(false));
    item.parentElement.addEventListener('scroll', () => reveal(false));
  }
  const label = () => {
    theme.title = document.documentElement.dataset.theme === 'dark' ? '切换浅色模式' : '切换深色模式';
    theme.setAttribute('aria-label', theme.title);
  };
  theme.onclick = () => {
    const el = document.documentElement;
    el.dataset.theme = el.dataset.theme === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem('mo-theme', el.dataset.theme);
    } catch {}
    label();
  };
  label();
  const dialog = $('#search'),
    input = $('#query'),
    results = $('#results');
  if (!/Mac|iPhone|iPad/.test(navigator.platform)) $('kbd').textContent = 'Ctrl K';
  function render() {
    results.replaceChildren();
    const q = input.value.trim().toLowerCase().split(/\s+/);
    const matches = (value) => q.every((word) => value.toLowerCase().includes(word));
    const put = (name, href, meta) => {
      const a = document.createElement('a'),
        s = document.createElement('span');
      a.textContent = name;
      s.textContent = meta;
      a.append(s);
      a.href = href;
      a.onclick = () => dialog.close();
      results.append(a);
    };
    for (const s of series)
      if (index.some(n => n.series === s.id) && matches(s.name + ' ' + s.desc))
        put(s.name, offline ? '#topics/' + s.id : s.href, '系列');
    for (const t of topics)
      if (index.some(n => n.topic === t.id) && matches([t.name, t.desc].join(' ')))
        put(t.name, offline ? '#' + t.id : t.href, '专题');
    for (const n of index)
      if (matches(n.text)) put(n.title, offline ? '#notes/' + n.slug : n.href, n.supplement ? '补充阅读' : n.lesson === 0 ? '导读' : n.lesson ? '第 ' + n.lesson + ' 课' : (series.find(t => t.id === n.series)?.name || '笔记'));
    if (!results.childElementCount) {
      const p = document.createElement('p');
      p.textContent = '没有找到匹配的专题或笔记';
      results.append(p);
    }
  }
  function show() {
    input.value = '';
    render();
    dialog.showModal();
    input.focus();
  }
  $('#openSearch').onclick = show;
  input.oninput = render;
  dialog.onclick = (e) => {
    if (
      e.target === dialog &&
      (e.clientX < dialog.getBoundingClientRect().left ||
        e.clientX > dialog.getBoundingClientRect().right ||
        e.clientY < dialog.getBoundingClientRect().top ||
        e.clientY > dialog.getBoundingClientRect().bottom)
    )
      dialog.close();
  };
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      dialog.open ? dialog.close() : show();
      return;
    }
    if (!dialog.open) return;
    const links = all('#results a'),
      i = links.indexOf(document.activeElement);
    if (e.key === 'Enter' && document.activeElement === input) {
      e.preventDefault();
      links[0]?.click();
    }
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      const n = i + (e.key === 'ArrowUp' ? -1 : 1);
      (links[n] || input).focus();
    }
  });
})();
