// Only the standalone file needs client-side navigation.
(() => {
  const main = document.querySelector('main');
  const pages = new Map([...document.querySelectorAll('template[data-path]')].map(t => [t.dataset.path, t]));
  function openPage() {
    const [section, slug, anchor] = location.hash.slice(1).split('/');
    const path = slug ? section + '/' + slug : section;
    const page = pages.get(path) || pages.get('home');
    if (page.dataset.path !== main.dataset.path) {
      main.replaceChildren(page.content.cloneNode(true));
      main.dataset.path = page.dataset.path;
      document.title = page.dataset.title;
      const active = page.dataset.section;
      document.body.dataset.section = active;
      for (const a of document.querySelectorAll('[data-nav]')) {
        if (a.dataset.nav === active) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
      }
      window.dispatchEvent(new Event('mo-page'));
    }
    let target;
    try {
      if (anchor) target = document.getElementById(decodeURIComponent(anchor));
    } catch {}
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }
  document.querySelector('.skip').onclick = e => {
    e.preventDefault();
    main.focus();
    window.scrollTo(0, 0);
  };
  window.addEventListener('hashchange', openPage);
  openPage();
})();
