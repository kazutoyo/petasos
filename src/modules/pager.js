// The native half of react-native-pager-view 9: one page is shown, commands and swipes change it. The order of the
// events follows PagerView.swift and PagerScrollDelegate.swift on iOS and ComposePagerView.kt on Android.
// ponytail: while the pager moves only the nearer page is shown, at rest. Right-to-left pagers are not supported.
(() => {
  const p = globalThis.__petasos, ios = globalThis.__petasosConfig.platform === 'ios', {view} = p, TYPE = 'RNCViewPager';
  const MOVE_MS = 350, FLICK = 0.3; // points per millisecond that turn the page. Neither was measured on a device.
  const pagers = new Map(); // tag -> {at: position in pages, page: last selected, enabled}
  const pages = f => [...view.children(f)];
  const send = (tag, type, payload) => { const f = view.find(tag); if (f) view.emit(f, type, payload); };
  const scroll = (tag, at) => { pagers.get(tag).at = at; send(tag, 'pageScroll', {position: Math.floor(at), offset: at - Math.floor(at)}); };
  const select = (tag, page) => { const s = pagers.get(tag); if (s.page !== page) { s.page = page; send(tag, 'pageSelected', {position: page}); } };
  const state = (tag, pageScrollState) => send(tag, 'pageScrollStateChanged', {pageScrollState});
  function settle(tag, page, start = p.now()) {
    const from = pagers.get(tag).at;
    if (ios) select(tag, page);
    p.move(tag, () => {
      const t = Math.min(1, (p.now() - start) / MOVE_MS);
      scroll(tag, t === 1 ? page : from + (page - from) * (1 - (1 - t) ** 3));
      return t === 1;
    }, () => { if (!ios) select(tag, page); scroll(tag, page); state(tag, 'idle'); });
  }
  p.views[TYPE] = f => {
    const tag = view.tag(f), count = pages(f).length;
    let s = pagers.get(tag);
    if (!count) return false;
    if (!s) {
      const page = Math.min(Math.max(0, view.props(f).initialPage ?? 0), count - 1);
      pagers.set(tag, (s = {at: page, enabled: view.props(f).scrollEnabled !== false}));
      s.given = view.props(f).scrollEnabled;
      select(tag, page);
      return true;
    }
    if (s.given !== view.props(f).scrollEnabled) { s.given = view.props(f).scrollEnabled; s.enabled = s.given !== false; }
    if (s.page < count) return false;
    s.at = count - 1;
    select(tag, count - 1);
    return true;
  };
  p.covers[TYPE] = f => {
    const s = pagers.get(view.tag(f)), shown = Math.round(s?.at ?? view.props(f).initialPage ?? 0);
    return new Set(pages(f).filter((_, i) => i !== shown).map(view.tag));
  };
  p.commands[TYPE] = (f, name, [value]) => {
    const tag = view.tag(f), s = pagers.get(tag);
    if (!s) return;
    if (name === 'setScrollEnabledImperatively') { s.enabled = value; return; }
    if (value < 0 || value >= pages(f).length || (s.page === value && s.at === value)) return;
    if (name === 'setPage') { if (!ios) state(tag, 'settling'); settle(tag, value); }
    if (name === 'setPageWithoutAnimation') { p.move(tag, () => true, () => {}); scroll(tag, value); select(tag, value); }
  };
  p.pans[TYPE] = {
    accepts(f, axis, delta) {
      const s = pagers.get(view.tag(f)), props = view.props(f);
      return !!s?.enabled && axis === (props.orientation === 'vertical' ? 'y' : 'x') && (delta < 0 ? s.at < pages(f).length - 1 : s.at > 0);
    },
    begin(f) { const s = pagers.get(view.tag(f)); s.from = s.at; state(view.tag(f), 'dragging'); },
    size: (f, axis) => view.rect(f)[axis === 'x' ? 'width' : 'height'],
    move(f, moved) {
      const s = pagers.get(view.tag(f)), before = s.at;
      const at = Math.min(Math.max(s.from - 1, 0, s.from - moved), s.from + 1, pages(f).length - 1);
      scroll(view.tag(f), at);
      return at !== before;
    },
    end(f, speed) {
      const tag = view.tag(f), {from, at} = pagers.get(tag);
      const page = Math.abs(speed) > FLICK ? (at >= from ? Math.ceil(at) : Math.floor(at)) : Math.round(at);
      state(tag, 'settling');
      settle(tag, page);
    },
  };
})();
