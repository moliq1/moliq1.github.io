(() => {
  const $ = (s) => document.querySelector(s),
    all = (s) => Array.from(document.querySelectorAll(s));
  const { index, topics } = JSON.parse($('#catalog').textContent);
  const offline = document.body.hasAttribute('data-offline');
  const root = $('[data-nav=home]').getAttribute('href');
  const theme = $('#theme');
  // Honor bookmarks from the first version of the site.
  if (!offline && document.body.dataset.section === 'home') {
    function redirectLegacy() {
      const [section, id] = location.hash.slice(1).split('/');
      if (section === 'archive' && topics.some(t => t.id === id))
        location.replace(root + 'topics/' + id + '/');
      else if (['topics', 'archive', 'about'].includes(section))
        location.replace(root + section + '/');
    }
    redirectLegacy();
    window.addEventListener('hashchange', redirectLegacy);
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
    for (const t of topics)
      if (index.some(n => n.topic === t.id) && matches([t.name, t.desc, t.keywords].join(' ')))
        put(t.name, offline ? '#topics/' + t.id : root + 'topics/' + t.id + '/', '专题');
    for (const n of index)
      if (matches(n.text)) put(n.title, offline ? '#notes/' + n.slug : n.href, n.series && n.lesson ? '第 ' + n.lesson + ' 课' : (topics.find(t => t.id === n.topic)?.name || '笔记'));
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
