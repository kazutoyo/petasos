// The native half of react-native-screens' tabs, which Expo Router's NativeTabs uses: which screen shows, the tab bar and
// its events. The order of the checks follows RNSTabBarController.mm on iOS and TabsContainer.kt on Android.
// ponytail: there is no More tab.
(() => {
  const p = globalThis.__petasos, {view, views, covers, draws, device} = p, ios = globalThis.__petasosConfig.platform === 'ios';
  const HOST = ios ? 'RNSTabsHostIOS' : 'RNSTabsHostAndroid', SCREEN = ios ? 'RNSTabsScreenIOS' : 'RNSTabsScreenAndroid', ACCESSORY = 'RNSTabsBottomAccessory';
  // iOS 26 and later: a floating bar, with a round search tab beside it and the accessory above. Android: Material 3.
  const BAR = ios ? {side: 21, bottom: 21, height: 62, gap: 8, accessory: 48, safe: 83} : {side: 0, bottom: 0, height: 80, gap: 0};
  p.plain.add(SCREEN).add('RNSTabsBottomAccessoryContent');
  // Expo Router hands the role of a tab on to its screen, where the platforms ignore it.
  if (p.roleOverrides) p.roleOverrides[SCREEN] = () => undefined;
  const hosts = new Map(); // host tag -> {key, provenance, byUser, asked}
  const screens = f => view.children(f).filter(c => c.type === SCREEN);
  const keyOf = screen => view.props(screen).screenKey;
  const layouts = new WeakMap();
  function layout(f, props) {
    const text = JSON.stringify(props);
    if (layouts.get(f.stateNode) === text) return;
    layouts.set(f.stateNode, text);
    globalThis.nativeFabricUIManager.setNativeProps(f.stateNode.node, props);
  }

  // Bar items in the host's coordinates. The sizes on iOS were read from an iPhone 17 simulator with iOS 27.2.
  function bar(f) {
    const {width, height} = view.rect(f), all = screens(f), top = height - BAR.bottom - BAR.height - (ios ? 0 : device.insets.bottom);
    const {small, key} = hosts.get(view.tag(f)) ?? {};
    if (small) {
      const main = {x: 28, y: top + 7, width: 48, height: 48}, other = all.find(s => view.props(s).tabRole === 'search');
      return {main, top, small, items: [{screen: all.find(s => keyOf(s) === key), rect: main}, ...(other ? [{screen: other, round: true, rect: {...main, x: width - 76}}] : [])]};
    }
    const search = ios ? all.filter(s => view.props(s).tabRole === 'search').slice(0, 1) : [], rest = all.filter(s => !search.includes(s));
    const main = {x: BAR.side, y: top, width: width - 2 * BAR.side - (search.length ? BAR.height + BAR.gap : 0), height: BAR.height};
    const items = rest.map((screen, i) => ({screen, rect: {...main, x: main.x + main.width / rest.length * i, width: main.width / rest.length}}));
    if (search.length) items.push({screen: search[0], round: true, rect: {x: width - BAR.side - BAR.height, y: top, width: BAR.height, height: BAR.height}});
    return {main, items, top};
  }
  // The first child of the first child and so on, where native code looks for the stack and the scroll view of a tab.
  const first = (f, test) => { while (f && !test(f)) f = view.children(f).find(c => c.type !== 'RNSScreenStackHeaderConfig'); return f; };
  const isScroll = f => /ScrollView$/.test(f.type) && !view.props(f).horizontal;
  // A press on the current tab goes back to its first screen, or else scrolls that to the top.
  function repeated(screen) {
    const {popToRoot = true, scrollToTop = true} = view.props(screen).specialEffects?.repeatedTabSelection ?? {}, stack = first(screen, f => f.type === 'RNSScreenStack');
    if (popToRoot && stack && p.popToRoot(stack)) return true;
    return scrollToTop && p.scrollToTop(first((stack && p.topScreen(stack)) ?? screen, isScroll));
  }
  function select(tag, key, actionOrigin) {
    const f = view.find(tag), state = hosts.get(tag), isRepeated = state.key === key;
    const tell = (screen, type) => screen && view.emit(screen, type, {});
    const before = screens(f).find(s => keyOf(s) === state.key), after = screens(f).find(s => keyOf(s) === key);
    state.key = key;
    state.provenance = state.provenance == null ? 0 : state.provenance + 1;
    if (actionOrigin === 'user') state.byUser = state.provenance;
    if (!isRepeated) { tell(before, 'willDisappear'); tell(after, 'willAppear'); }
    view.emit(f, 'tabSelected', {selectedScreenKey: key, provenance: state.provenance, isRepeated, hasTriggeredSpecialEffect: isRepeated && actionOrigin === 'user' && !!repeated(after), actionOrigin});
    if (!isRepeated) { tell(before, 'didDisappear'); tell(after, 'didAppear'); }
  }
  function press(tag, screen) {
    const f = view.find(tag), {key, provenance} = hosts.get(tag), props = view.props(screen);
    // A tap on the only tab left just brings the others back.
    const {small, key: current} = hosts.get(tag);
    if (small) { minimize(f, false); if (props.screenKey === current) return; }
    if (props.preventNativeSelection && props.screenKey !== key) view.emit(f, 'tabSelectionPrevented', {selectedScreenKey: key, provenance, preventedScreenKey: props.screenKey});
    else select(tag, props.screenKey, 'user');
  }
  const up = (n, test) => { for (; n; n = n.return) if (test(n)) return n; return null; };
  function minimize(f, small) {
    hosts.get(view.tag(f)).small = small;
    views[HOST](f);
  }
  // The scroll view that the bar follows is the first one in the screen, as for its insets.
  p.dragged = (f, down) => {
    const host = ios && f && up(f, n => n.type === HOST), props = host && view.props(host), behavior = props?.tabBarMinimizeBehavior;
    if (!host || props.tabBarHidden || !['onScrollDown', 'onScrollUp'].includes(behavior) || !p.adjusts(f)) return;
    const {key, small = false} = hosts.get(view.tag(host)), to = down === (behavior === 'onScrollDown');
    const search = screens(host).find(s => keyOf(s) === key && view.props(s).tabRole === 'search');
    if (small !== to && !(to && search)) minimize(host, to);
  };
  views[HOST] = f => {
    const tag = view.tag(f), {navStateRequest: request, rejectStaleNavStateUpdates, tabBarHidden} = view.props(f);
    let state = hosts.get(tag), answered = false;
    if (!state) hosts.set(tag, (state = {}));
    if (request && state.asked !== request && screens(f).some(s => keyOf(s) === request.selectedScreenKey)) {
      const old = state.asked, first = state.key == null;
      state.asked = request;
      const {selectedScreenKey: key, baseProvenance: base} = request;
      if (first || old.selectedScreenKey !== key || old.baseProvenance !== base) {
        const reason = rejectStaleNavStateUpdates && base < (state.byUser ?? -1) ? 'stale' : !first && key === state.key ? 'repeated' : null;
        if (reason) view.emit(f, 'tabSelectionRejected', {selectedScreenKey: state.key, provenance: state.provenance, rejectedScreenKey: key, rejectedBaseProvenance: base, rejectionReason: reason});
        else select(tag, key, 'programmatic-js');
        answered = true;
      }
    }
    if (tabBarHidden) return answered;
    const origin = view.rect(f), {main, items, top, small} = bar(f), tabs = [];
    for (const [id, item] of p.headerItems) if (item.screen === f && item.node.role === 'tab') p.headerItems.delete(id);
    // Hermes shares the variables of a loop between closures, so this is not a for...of.
    items.forEach(({screen, rect, round}) => {
      const props = view.props(screen), id = String(-view.tag(screen));
      p.headerItems.set(id, {config: ios ? null : f, screen: f, press: () => press(tag, screen), node: {id, role: 'tab', name: props.tabBarItemAccessibilityLabel ?? props.title ?? undefined,
        testId: props.tabBarItemTestID, rect: {...rect, x: origin.x + rect.x, y: origin.y + rect.y}, states: {hidden: false, selected: keyOf(screen) === state.key},
        children: !ios && props.title ? [{id: `${id}-title`, role: 'text', text: props.title, rect: {x: origin.x + rect.x, y: origin.y + rect.y + 48, width: rect.width, height: 16}, states: {hidden: false}, children: []}] : [],
        ...(small && !round && {value: 'Collapsed'})}});
      tabs.push(p.headerItems.get(id).node);
    });
    if (ios) p.headerItems.set(`-${tag}`, {config: f, screen: null, node: {id: `-${tag}`, role: 'tablist', name: 'Tab Bar', rect: {x: origin.x, y: origin.y + top, width: origin.width, height: origin.height - top}, states: {hidden: false}, children: tabs}});
    const accessory = view.children(f).find(c => c.type === ACCESSORY);
    const side = small ? 88 : BAR.side;
    if (accessory) layout(accessory, {position: 'absolute', left: side, right: side, top: small ? main.y : top - BAR.gap - BAR.accessory, height: BAR.accessory, borderRadius: BAR.accessory / 2, overflow: 'hidden', zIndex: 1});
    return answered;
  };
  // Expo Router keeps the content of a tab above the bar with this view. Its insets are added to its margins.
  views.RNSSafeAreaView = f => {
    const {edges = {}, insetType = 'all'} = view.props(f), style = view.style(view.props(f)), host = up(f, n => n.type === HOST), parent = view.rect(f.return && up(f.return, n => n.stateNode?.node) || f);
    const bars = !ios && insetType !== 'system' && host && !view.props(host).tabBarHidden ? BAR.height + device.insets.bottom : 0, system = insetType !== 'interface';
    const insets = ios ? {top: Math.max(0, device.insets.top - parent.y), bottom: Math.max(0, parent.y + parent.height - p.safeBottom(f))} : {top: system ? device.insets.top : 0, bottom: Math.max(bars, system ? device.insets.bottom : 0)};
    const own = side => Number(style[`margin${side}`] ?? style.marginVertical ?? style.margin) || 0;
    layout(f, {marginTop: own('Top') + (edges.top ? insets.top : 0), marginBottom: own('Bottom') + (edges.bottom ? insets.bottom : 0)});
    return false;
  };
  covers[HOST] = f => {
    const {key} = hosts.get(view.tag(f)) ?? {}, hidden = screens(f).filter(s => keyOf(s) !== key).map(view.tag), {bottomAccessoryHidden, tabBarHidden} = view.props(f);
    for (const accessory of view.children(f).filter(c => c.type === ACCESSORY)) {
      if (bottomAccessoryHidden || tabBarHidden) hidden.push(view.tag(accessory));
    }
    return new Set(hidden);
  };
  // React keeps a version of the content for each placement.
  covers[ACCESSORY] = f => { const host = up(f, n => n.type === HOST), unused = host && hosts.get(view.tag(host))?.small ? 'regular' : 'inline'; return new Set(view.children(f).filter(c => view.props(c).environment === unused).map(view.tag)); };

  if (ios) {
    // UIKit adds the bar and the accessory to the safe area of the tabs' screens.
    const {safeBottom, adjusts} = p;
    const up = (f, test) => { for (f = f?.return; f && !test(f); f = f.return); return f; };
    p.safeBottom = f => {
      const host = up(f, n => n.type === HOST), {bottomAccessoryHidden, tabBarHidden} = host ? view.props(host) : {};
      if (!host || tabBarHidden || !up(f, n => n.type === SCREEN)) return safeBottom(f);
      // The small bar has the accessory beside it.
      const accessory = !bottomAccessoryHidden && !hosts.get(view.tag(host))?.small && view.children(host).some(c => c.type === ACCESSORY), {y, height} = view.rect(host);
      return y + height - BAR.safe - (accessory ? BAR.accessory + BAR.gap : 0);
    };
    // It also adjusts the scroll view that comes first in each screen.
    p.adjusts = f => {
      const own = view.props(f).contentInsetAdjustmentBehavior;
      if (own && own !== 'never') return adjusts(f);
      let screen = up(f, n => n.type === SCREEN);
      if (!screen || view.props(screen).overrideScrollViewContentInsetAdjustmentBehavior === false) return false;
      while (screen && screen.type !== f.type) screen = view.children(screen)[0];
      return !!screen && view.tag(screen) === view.tag(f);
    };
  }

  const DARK = {glass: 0x8c1a1a1c, line: 0x40ffffff, text: 0xffffffff}, LIGHT = {glass: 0x8cf7f7f7, line: 0x14000000, text: 0xff1c1c1e};
  const luminance = c => ((c >> 16 & 255) * 3 + (c >> 8 & 255) * 6 + (c & 255)) / 2550;
  function look(f) {
    const {key} = hosts.get(view.tag(f)) ?? {}, screen = screens(f).find(s => keyOf(s) === key), appearance = (screen && view.props(screen).standardAppearance) ?? {};
    return {key, appearance, states: (ios ? appearance.stacked : appearance) ?? {}, back: appearance.tabBarBackgroundColor};
  }
  // A dark app without a system-wide dark mode shows it in the colour behind its tabs.
  const theme = back => (typeof back === 'number' && luminance(back) < 0.5 ? DARK : LIGHT);
  function icon(screen, selected, rect, tint) {
    const props = view.props(screen), key = ios ? 'iconImageSource' : 'imageIconResource', given = (selected && props[ios ? 'selectedIconImageSource' : 'selectedImageIconResource']) || props[key];
    // `require('./icon.png')` is a number, which React Native turns into an address on the way to the native view.
    const source = typeof given === 'number' ? screen.stateNode.canonical.viewConfig.validAttributes[key].process(given) : given;
    const name = (selected && props.selectedIconResourceName) || props.iconResourceName;
    if (ios && name && (props.iconType ?? 'sfSymbol') === 'sfSymbol') return {image: `sf:${name}:22:0`, rect, fit: 'symbol', tint};
    const uri = source?.uri;
    if (!uri) return null;
    const glyph = /^glyph:([^:]*):([\d.]+):(.*)$/s.exec(uri);
    return glyph ? {text: glyph[3], family: glyph[1], size: Number(glyph[2]), rect, color: tint} : {image: uri, rect, fit: 'contain', ...(props.iconImageRenderingMode !== 'original' && {tint})};
  }
  draws[HOST] = f => {
    const props = view.props(f);
    if (props.tabBarHidden) return null;
    const {key, appearance, states, back} = look(f), {main, items, small} = bar(f), {width, height} = view.rect(f), {glass, line, text} = theme(back), out = [];
    const pill = r => p.box(r.x, r.y, r.width, r.height, r.height / 2);
    if (ios) out.push({path: pill(main), backdrop: 4, fill: glass, stroke: line, width: 0.5});
    else out.push({path: p.box(0, main.y, width, height - main.y), fill: typeof back === 'number' ? back : 0xfff3edf7});
    for (const {screen, rect, round: alone} of items) {
      const round = alone || small;
      const own = view.props(screen), selected = own.screenKey === key, colors = states[selected ? 'selected' : 'normal'] ?? {};
      // Liquid Glass picks the colour of the other tabs itself.
      const tint = (ios && !selected ? null : colors.tabBarItemIconColor) ?? (selected ? props.tabBarTintColor : null) ?? text, title = (ios && !selected ? null : colors.tabBarItemTitleFontColor) ?? tint;
      if (alone) out.push({path: pill(rect), backdrop: 4, fill: glass, stroke: line, width: 0.5});
      if (selected && ios && !round) out.push({path: pill({x: rect.x + 4, y: rect.y + 4, width: rect.width - 8, height: rect.height - 8}), fill: glass});
      if (selected && !ios && appearance.tabBarItemActiveIndicatorEnabled !== false) out.push({path: p.box(rect.x + rect.width / 2 - 32, rect.y + 12, 64, 32, 16), fill: appearance.tabBarItemActiveIndicatorColor ?? 0xffe8def8});
      const at = {x: rect.x + rect.width / 2 - 14, y: ios ? round ? rect.y + rect.height / 2 - 14 : rect.y + 9 : rect.y + 14};
      out.push(icon(screen, selected, [at.x, at.y, 28, 28], tint));
      if (own.title && !round) out.push({text: own.title, size: ios ? 10 : 12, weight: ios ? 600 : 500, color: title, rect: [rect.x, ios ? rect.y + 38 : rect.y + 48, rect.width, 16]});
    }
    return out.filter(Boolean).map(op => ({...op, over: 1}));
  };
  draws[ACCESSORY] = f => {
    const {width, height} = view.rect(f), host = f.return && look((function up(n) { return n.type === HOST ? n : up(n.return); })(f)), {glass, line} = theme(host?.back);
    return [{path: p.box(0, 0, width, height, height / 2), backdrop: 4, fill: glass, stroke: line, width: 1}];
  };
})();
