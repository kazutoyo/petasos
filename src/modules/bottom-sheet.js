// @bsky.app/bottom-sheet on iOS: a compact-width UIKit sheet is bottom-anchored, full width,
// dimmed behind, and reports the size that its portal content uses for safe-area layout.
(() => {
  const p = globalThis.__petasos, {view, views, draws, device} = p, ios = globalThis.__petasosConfig.platform === 'ios';
  const TYPE = 'ViewManagerAdapter_BottomSheet';
  const states = new WeakMap(); // canonical element -> presentation state
  const open = new Map(); // tag -> state
  const argb = value => typeof value === 'number' ? value >>> 0 : null;
  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));

  (p.viewConfigs ??= Object.create(null)).BottomSheet = () => ({
    validAttributes: {
      fullHeight: true, cornerRadius: true, backgroundColor: true, containerBackgroundColor: true,
      colorScheme: true, minHeight: true, maxHeight: true, contentScrollViewTag: true,
      preventDismiss: true, preventExpansion: true, disableDrag: true, popover: true,
      popoverWidth: true, sourceViewTag: true,
      onAttemptDismiss: true, onSnapPointChange: true, onStateChange: true, onPresentationSizeChange: true,
    },
    directEventTypes: {
      topAttemptDismiss: {registrationName: 'onAttemptDismiss'},
      topSnapPointChange: {registrationName: 'onSnapPointChange'},
      topStateChange: {registrationName: 'onStateChange'},
      topPresentationSizeChange: {registrationName: 'onPresentationSizeChange'},
    },
  });

  function close(f, s) {
    if (!s || s.closed) return;
    s.closed = true;
    open.delete(view.tag(f));
    view.emit(f, 'stateChange', {state: 'closed'});
  }

  const topSheet = () => {
    for (const tag of [...open.keys()].reverse()) {
      const f = view.find(tag);
      if (!f) { open.delete(tag); continue; }
      const s = states.get(f.stateNode.canonical);
      if (s?.presented && !s.closed) return {f, s};
    }
    return null;
  };

  p.registerPresentation?.({
    id: 'bsky.bottom-sheet',
    layer: 'popup',
    current: () => topSheet()?.f ?? null,
    outside({target}) {
      const active = topSheet();
      if (!active) return false;
      if (target && view.within(target, active.f)) return false;
      if (!view.props(active.f).preventDismiss) close(active.f, active.s);
      return true;
    },
    back() {
      const active = topSheet();
      if (!active) return 'pass';
      if (!view.props(active.f).preventDismiss) close(active.f, active.s);
      return 'handled';
    },
  });

  const dismiss = tag => {
    const f = view.find(tag);
    if (f) close(f, states.get(f.stateNode.canonical));
  };

  p.expoModule?.('BottomSheet', {
    async dismissAll() { for (const tag of [...open.keys()]) dismiss(tag); },
    ViewPrototypes: {BottomSheet: {dismiss() { dismiss(this.nativeTag); }}},
  });

  const sizingKey = props => `${!!props.fullHeight}:${props.minHeight ?? ''}:${props.maxHeight ?? ''}`;

  function applyFrame(f, s, props) {
    const width = device.width;
    const available = device.height - device.insets.top;
    let height = Math.min(s.baseHeight, available);
    if (props.maxHeight != null) height = Math.min(height, props.maxHeight);
    if (props.minHeight != null) height = Math.max(height, Math.min(props.minHeight, available));
    if (props.fullHeight) height = available;
    // Before iOS 26 a custom detent is measured above the bottom safe area, so the visible sheet is that much taller.
    // iOS 26 subtracts the same inset from the detent instead (see SheetViewController.swift in @bsky.app/bottom-sheet).
    if (ios && !props.fullHeight && Number.parseFloat(device.osVersion) < 26) height += device.insets.bottom;
    height = clamp(height, 1, available);
    const frame = {position: 'absolute', left: 0, top: device.height - height, width, height, right: 'auto', bottom: 'auto'};
    s.frame = {...frame, y: frame.top};
    s.sizing = sizingKey(props);
    globalThis.nativeFabricUIManager.setNativeProps(f.stateNode.node, frame);
    const insets = {...device.insets};
    view.emit(f, 'presentationSizeChange', {width, height, isPopover: false, safeAreaInsets: insets, bottomOffset: 0});
    view.emit(f, 'snapPointChange', {snapPoint: props.fullHeight ? 2 : 1});
  }

  function present(tag, key) {
    const f = view.find(tag);
    if (!f || f.stateNode.canonical !== key) return;
    const s = states.get(key);
    if (!s || s.closed) return;
    const props = view.props(f);
    if (s.presented) {
      if (s.sizing !== sizingKey(props)) applyFrame(f, s, props);
      return;
    }
    const rect = view.rect(f);
    if (!(rect.width > 0) || !(rect.height > 0)) {
      if ((s.retries = (s.retries ?? 0) + 1) < 12) p.after(p.frame, () => present(tag, key));
      return;
    }
    s.baseHeight = rect.height;
    s.presented = true;
    applyFrame(f, s, props);
    view.emit(f, 'stateChange', {state: 'open'});
  }

  views[TYPE] = f => {
    const key = f.stateNode.canonical, tag = view.tag(f), props = view.props(f);
    let s = states.get(key);
    if (!s) states.set(key, s = {presented: false, closed: false});
    if (!open.has(tag)) open.set(tag, s);
    if (!s.closed && (!s.presented || s.sizing !== sizingKey(props))) p.after(0, () => present(tag, key));
    return false;
  };

  p.commands[TYPE] = (f, name) => {
    if (name === 'dismiss') close(f, states.get(f.stateNode.canonical));
  };

  draws[TYPE] = f => {
    const s = states.get(f.stateNode.canonical), props = view.props(f), {width, height} = view.rect(f, false);
    if (!s?.presented || !(width > 0) || !(height > 0)) return null;
    const fill = argb(props.containerBackgroundColor) ?? argb(props.backgroundColor) ?? ((props.colorScheme ?? 'light') === 'dark' ? 0xff101418 : 0xffffffff);
    const radius = Math.max(0, Math.min(props.cornerRadius ?? 10, width / 2, height / 2));
    return [
      {scrim: 0x33000000, raise: 1},
      {path: p.box(0, 0, width, height + radius, radius), fill},
    ];
  };
})();
