(() => {
  const $ = (s) => document.querySelector(s),
    all = (s) => Array.from(document.querySelectorAll(s));
  const { index, topics } = JSON.parse($('#catalog').textContent),
    home = document.body.dataset.home === 'yes';
  const root = home ? '' : $('#nav a[data-nav=home]').getAttribute('href').split('#')[0],
    theme = $('#theme'),
    menu = $('#menu'),
    nav = $('#nav');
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
  const setMenu = (on) => {
    menu.setAttribute('aria-expanded', String(on));
    nav.classList.toggle('open', on);
  };
  menu.onclick = () => setMenu(menu.getAttribute('aria-expanded') !== 'true');
  document.addEventListener('click', (e) => {
    if (!menu.contains(e.target)) setMenu(false);
  });
  const title = document.title;
  function route() {
    let [name, id = '', anchor = ''] = location.hash.slice(1).split('/');
    const panel = $('#offline-reader');
    if (panel && name === 'notes') {
      const tmpl = all('template[data-entry]').find((t) => t.dataset.entry === id);
      if (tmpl) {
        for (const v of ['#homeView', '#aboutView', '#archiveView']) $(v).hidden = true;
        if (panel.dataset.slug !== id) {
          panel.replaceChildren(tmpl.content.cloneNode(true));
          panel.dataset.slug = id;
        }
        panel.hidden = false;
        for (const a of all('[data-nav]')) a.removeAttribute('aria-current');
        $('[data-nav="archive"]').setAttribute('aria-current', 'page');
        document.title = panel.querySelector('h1').textContent + ' · ' + title.split(' · ').pop();
        window.dispatchEvent(new Event('mo-page'));
        let h;
        try {
          h = anchor && document.getElementById(decodeURIComponent(anchor));
        } catch {}
        if (h && panel.contains(h)) h.scrollIntoView();
        else window.scrollTo(0, 0);
        return;
      }
    }
    if (panel && !panel.hidden) {
      panel.hidden = true;
      panel.replaceChildren();
      panel.dataset.slug = '';
      window.dispatchEvent(new Event('mo-page'));
    }
    if (!home) name = 'archive';
    if (!['archive', 'about', 'topics'].includes(name)) name = 'home';
    if (!topics.some((t) => t.id === id)) id = '';
    for (const a of all('[data-nav]')) {
      if (a.dataset.nav === name) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    if (!home) return;
    $('#homeView').hidden = !['home', 'topics'].includes(name);
    $('#archiveView').hidden = name !== 'archive';
    $('#aboutView').hidden = name !== 'about';
    document.title =
      name === 'archive'
        ? (topics.find((t) => t.id === id)?.name ?? '笔记归档') + ' · ' + title
        : name === 'about'
          ? '关于我 · ' + title
          : title;
    if (name === 'archive') {
      for (const a of all('[data-filter]'))
        a.setAttribute('aria-current', a.dataset.filter === id ? 'true' : 'false');
      let number = 0;
      for (const n of all('[data-topic]')) {
        n.hidden = !!id && n.dataset.topic !== id;
        if (!n.hidden) number++;
      }
      $('#empty').hidden = number > 0;
    }
    if (name === 'topics') $('#topics').scrollIntoView({ block: 'start' });
    else window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', route);
  if ($('#offline-reader')) {
    document.querySelector('.skip').onclick = (e) => {
      e.preventDefault();
      $('#main').focus();
      window.scrollTo(0, 0);
    };
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[href^="#notes/"]');
      if (a && location.hash === a.hash) route();
    });
  }
  if ($('#offline-reader') && !location.hash && document.body.dataset.start)
    location.hash = document.body.dataset.start;
  route();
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
      if (matches([t.name, t.desc, t.keywords].join(' ')))
        put(t.name, root + '#archive/' + t.id, '专题');
    for (const n of index)
      if (matches(n.text)) put(n.title, $('#offline-reader') ? '#notes/' + n.slug : n.href, n.date);
    if (!results.childElementCount) {
      const p = document.createElement('p');
      p.textContent = '没有找到匹配的专题或笔记';
      results.append(p);
    }
  }
  function show() {
    setMenu(false);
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
    if (e.key === 'Escape') setMenu(false);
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
