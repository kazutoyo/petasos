// @expo/ui 58.2.1. The universal components have already translated props and modifiers.
// Register the ExpoUI native module and defer layout tables until the first Expo UI view.
(() => {
  const p = globalThis.__petasos, ios = globalThis.__petasosConfig.platform === 'ios';
  const SharedObject = globalThis.expo?.SharedObject;
  p.lazyExpoModule('ExpoUI', () => {
    // useNativeState passes a shared object ID to the native field, not a copy of the value.
    let nextState = 0;
    class ObservableState extends SharedObject {
      constructor({value}) {
        super();
        this.current = value;
        this.__expo_shared_object_id__ = ++nextState;
        (p.uiStates ??= new Map()).set(nextState, this);
      }
      getValue() { return this.current; }
      setValue({value}) {
        if (value === this.current) return;
        this.current = value;
        p.invalidate();
      }
      setOnChange(fn) { if (fn) p.unsupported('ExpoUI.ObservableState.onChange'); }
      release() { p.uiStates.delete(this.__expo_shared_object_id__); }
    }
    class WorkletCallback extends SharedObject {}
    const input = {
      async focus() { p.focusField(this.nativeTag); },
      async blur() { p.blurField(this.nativeTag); },
      async clear() { p.controls.get(p.view.find(this.nativeTag))?.input?.clear(); },
      async setSelection() { p.unsupported('ExpoUI.TextInput.setSelection'); },
    };
    return {ViewPrototypes: {
      ExpoUI_SecureFieldView: input,
      ExpoUI_BasicTextFieldView: input,
      ExpoUI_ModalBottomSheetView: {async hide() {
        const f = p.view.find(this.nativeTag);
        if (f) p.controls.get(f)?.hide?.();
      }},
      ExpoUI_TextFieldView: ios ? input : {async setText(text) {
        const f = p.view.find(this.nativeTag);
        if (!f) return p.unsupported('ExpoUI.TextFieldView.setText');
        (p.fieldLabels ??= new WeakMap()).set(f.stateNode.canonical, text);
        p.invalidate();
      }},
    }, ObservableState, WorkletCallback, getMaterialColors: () => ({...p.materialPalette()})};
  });
})();
const lazyExpoUIConfig = name => { installExpoUI(); return __petasos.viewConfigs.ExpoUI(name); };
__petasos.expoUIConfig = lazyExpoUIConfig;
(__petasos.viewConfigs ??= Object.create(null)).ExpoUI = lazyExpoUIConfig;
__petasos.views.ViewManagerAdapter_ExpoUI_HostView = f => { installExpoUI(); return __petasos.views[f.type](f); };
function installExpoUI() {
  const p = globalThis.__petasos, {view, device} = p, ios = globalThis.__petasosConfig.platform === 'ios';
  p.enableControlRouting();
  const fabric = globalThis.nativeFabricUIManager, host = p.fantom;
  const prefix = 'ViewManagerAdapter_ExpoUI_', kind = f => f.type.slice(prefix.length);
  const row = ios ? 'HStackView' : 'RowView', column = ios ? 'VStackView' : 'ColumnView', toggle = ios ? 'ToggleView' : 'SwitchView';
  const events = {SliderView: ios ? 'ValueChanged' : 'ValueChange', Button: ios ? 'ButtonPress' : 'ButtonPressed', [toggle]: ios ? 'IsOnChange' : 'CheckedChange', HostView: 'LayoutContent'};
  if (ios) Object.assign(events, {ImageView: 'Tap', DisclosureGroupView: 'IsExpandedChange'});
  else events.CheckboxView = 'CheckedChange';
  const dataList = ios ? 'DataListForEachView' : 'LazyItemsView';
  const pool = ios ? 'DataListForEachPoolView' : 'LazyItemsPoolView';
  const cell = ios ? 'DataListForEachItemView' : 'LazyItemsSlotView';
  events[dataList] = 'WindowChange';
  const inputs = ios ? ['TextFieldView', 'SecureFieldView'] : ['BasicTextFieldView'];
  for (const name of inputs) events[name] = ios ? ['TextChange', 'FocusChange'] : ['ValueChange', 'FocusChanged', 'KeyboardAction'];
  const buttons = ios ? ['Button'] : ['Button', 'OutlinedButton', 'TextButton'];
  for (const name of buttons) events[name] = events.Button;
  p.expoUIConfig = p.viewConfigs.ExpoUI = name => {
    const directEventTypes = {}, validAttributes = {};
    for (const event of ['GlobalEvent', events[name]].flat().filter(Boolean)) {
      directEventTypes['top' + event] = {registrationName: 'on' + event};
      validAttributes['on' + event] = true;
    }
    return {validAttributes, directEventTypes};
  };

  // Compose gives a line the height of the font, without the padding that React Native's text has.
  const measure = ios ? p.measure : (text, size, weight) => ({width: p.measure(text, size, weight).width, height: Math.round(size * 1.171875 * device.scale) / device.scale});
  function textColor(value, field = 'TextView.color') {
    if (value === 'transparent') return 0;
    if (ios && value === 'secondaryLabel') return ink; // the supporting text of a list item is as dark as its title on iOS 27.2
    if (typeof value === 'number') return value >>> 0;
    const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(value)?.[1];
    if (!hex) fail(field + '.' + value);
    const rgba = hex.length < 5 ? hex.replace(/./g, '$&$&') : hex;
    return parseInt((rgba.slice(6) || 'ff') + rgba.slice(0, 6), 16);
  }

  // Drawing.inc centers one line per op.
  function paragraph(control, text, size, weight, color, align, maxW, limit, lineHeight = measure('M', size, weight).height) {
    const {lines, width} = p.lines(text, size, weight, maxW, limit);
    lines.forEach((line, i) => {
      const w = Math.min(width, measure(line, size, weight).width);
      if (line) control.draw.push({text: line, size, weight, color, rect: [(width - w) * align, i * lineHeight, w, lineHeight]});
    });
    return {width, height: lines.length * lineHeight};
  }

  const allowed = {
    [dataList]: 'itemKeys revision estimatedItemSize onWindowChange', [pool]: '', [cell]: 'index revision itemKey',
    SliderView: ios ? 'value min max step mostRecentEventCount onValueChanged' : 'value min max steps enabled onValueChange',
    SlotView: ios ? 'name' : 'slotName',
    ...(ios ? {ScrollViewComponent: 'axes showsIndicators', FormView: '', ListView: 'onSelectionChange', ListForEachView: '', SectionView: 'title', DisclosureGroupView: 'isExpanded onIsExpandedChange'} : {AnimatedVisibilityView: 'visible enterTransition exitTransition', LazyColumnView: 'contentPadding verticalArrangement', ListItemView: 'colors'}),
    RNHostView: 'matchContentsHorizontal matchContentsVertical layoutRoot expoInternalSizeFromChildren onLayout',
    HostView: 'style pointerEvents matchContentsVertical matchContentsHorizontal layoutDirection onLayoutContent onLayout',
    [row]: ios ? 'spacing alignment resolvesChildPercentages' : 'verticalAlignment horizontalArrangement resolvesChildPercentages',
    [column]: ios ? 'spacing alignment resolvesChildPercentages' : 'horizontalAlignment verticalArrangement resolvesChildPercentages',
    SpacerView: ios ? 'minLength' : '',
    TextView: ios ? 'text' : 'text fontSize fontWeight color textAlign maxLines typography',
    Button: ios ? 'label onButtonPress' : 'enabled onButtonPressed',
    [toggle]: ios ? 'isOn label onIsOnChange' : 'value enabled nativeClickable onCheckedChange',
  };
  if (ios) allowed.ImageView = 'systemName useTapGesture onTap';
  else Object.assign(allowed, {CheckboxView: allowed[toggle], BoxView: '', IconView: 'source size tint inheritTint contentDescription'});
  for (const name of inputs) allowed[name] = 'autoFocus maxLength ' + (ios ?
    'text placeholder axis onTextChange onFocusChange' :
    'value readOnly singleLine minLines maxLines visualTransformation keyboardOptions onValueChange onFocusChanged onKeyboardAction');
  if (!ios) Object.assign(allowed, {InnerTextFieldView: '', PlaceholderView: ''});
  for (const name of buttons) allowed[name] = allowed.Button;
  const fields = {
    accessibilityLabel: ['label'], semantics: ['contentDescription'], onSubmit: ['eventListener'],
    universalLayout: ['widthPoints', 'heightPoints'],
    padding: ios ? ['all', 'horizontal', 'vertical', 'top', 'bottom', 'leading', 'trailing'] : ['start', 'top', 'end', 'bottom'],
    graphicsLayer: ['rotationZ'], background: ios ? ['style'] : ['color', 'animationSpec'], border: ios ? ['content', 'width'] : ['borderWidth', 'borderColor'],
    ...(ios ? {clipShape: ['shape', 'cornerRadius'], opacity: ['value']} : {paddingAll: ['all'], clip: ['shape'], alpha: ['alpha']}),
    lineLimit: ['limit'], foregroundStyle: ['style'], multilineTextAlignment: ['alignment'],
    contentShape: ['shape'], onTapGesture: ['eventListener'], clickable: ['eventListener', 'indication'],
    font: ['size', 'weight'], toggleable: ['role', 'value', 'enabled', 'eventListener'],
    verticalScroll: [], horizontalScroll: [], fillMaxWidth: [], width: ['width'], height: ['height'], size: ['width', 'height'], frame: ['width', 'height', 'maxWidth', 'alignment'],
    weight: ['weight'], defaultMinSize: ['minWidth', 'minHeight'], testID: ['testID'], disabled: ['disabled'], buttonStyle: ['style'],
  };
  const fail = what => p.unsupported('ExpoUI.' + what);
  const presentations = expoUIPresentations({p, view, ios, kind, layout, read, fail, allowed, events, fields, textColor, measure});
  function read(f, context) {
    const name = kind(f), a = view.props(f), mods = {};
    if (!f.type.startsWith(prefix) || !Object.hasOwn(allowed, name)) fail(f.type);
    if (name === 'HostView' && a.modifiers?.length) fail(name + '.' + a.modifiers[0].$type);
    const keys = ('children ref modifiers testID onGlobalEvent ' + allowed[name]).split(' ');
    for (const key in a) {
      if (a[key] == null || keys.includes(key)) continue;
      if (ios && [dataList, 'ListForEachView'].includes(name) && ['deleteEnabled', 'moveEnabled'].includes(key) && !a[key]) continue;
      if (ios && name === 'HostView' && ['seedColor', 'colorScheme'].includes(key)) { p.omit('ExpoUI.HostView.' + key); continue; }
      if (name === 'HostView' && ['fitContentsVertical', 'fitContentsHorizontal'].includes(key) && !a[key]) continue;
      fail(name + '.' + key);
    }
    const seen = new Set();
    for (const m of a.modifiers ?? []) {
      const t = m.$type;
      if (!Object.hasOwn(fields, t)) fail(name + '.' + t);
      for (const key in m) if (key !== '$type' && m[key] != null && !fields[t].includes(key)) fail(name + '.' + t + '.' + key);
      if (m.animationSpec && (m.animationSpec.$type !== 'spring' || Object.keys(m.animationSpec).length !== 1)) fail(name + '.' + t + '.animationSpec');
      if (name === 'IconView' && t === 'graphicsLayer' && m.rotationZ?.$animated && m.rotationZ.animationSpec?.$type === 'spring' && [0, 180].includes(m.rotationZ.targetValue)) {
        mods.rotation = m.rotationZ.targetValue;
        continue;
      }
      // Fixed dimensions are also emitted as frame or size modifiers.
      if (t === 'universalLayout') {
        for (const axis of ['width', 'height']) {
          const value = m[axis + 'Points'];
          if (value != null && !a.modifiers.some(v => ['frame', 'size', axis].includes(v.$type) && v[axis] === value)) fail(name + '.' + t + '.' + axis);
        }
        continue;
      }
      if (m.maxWidth != null && (m.maxWidth !== Infinity || m.width != null || ![row, column, 'GroupView'].includes(name))) fail(name + '.frame.maxWidth');
      if (['padding', 'paddingAll', 'background', 'border', 'clipShape', 'clip', 'alpha', 'opacity'].includes(t) ||
          name !== 'SpacerView' && (ios ? t === 'frame' : ['width', 'height', 'size'].includes(t) && m.width !== 'max')) {
        (mods.layers ??= []).push(m);
        continue;
      }
      if (seen.has(t)) fail(name + '.duplicate ' + t);
      seen.add(t);
      if (t === 'tag' && ios && name === 'TextView' && context === 'picker') mods.tag = m.tag;
      else if (presentations.modifier(name, t, m, mods)) continue;
      else if (ios && inputs.includes(name) && ['accessibilityLabel', 'onSubmit', 'font', 'foregroundStyle'].includes(t)) mods[t] = m;
      else if (!ios && name === 'BoxView' && t === 'semantics') mods.label = m.contentDescription;
      else if (!ios && ['TextView', 'BoxView'].includes(name) && t === 'fillMaxWidth') mods.fill = true;
      else if (!ios && (name === column && t === 'verticalScroll' || name === row && t === 'horizontalScroll')) mods.scroll = true;
      else if (name === 'ImageView' && (t === 'foregroundStyle' || t === 'font' && m.weight == null)) mods[t] = m;
      else if (!ios && [column, 'ListItemView'].includes(name) && t === 'fillMaxWidth') mods.fill = true;
      else if (['BoxView', 'ListItemView'].includes(name) && t === 'clickable' && m.indication !== false) mods.tap = t;
      else if (ios && name === 'TextView' && ['font', 'lineLimit', 'multilineTextAlignment', 'foregroundStyle'].includes(t)) mods[t] = m;
      else if (ios && ['TextView', row, column, 'ScrollViewComponent'].includes(name) && t === 'contentShape' && m.shape === 'rectangle') continue;
      else if (['TextView', row, column, 'ScrollViewComponent'].includes(name) && t === (ios ? 'onTapGesture' : 'clickable') && m.indication !== false) mods.tap = t;
      else if (!ios && name === row && t === 'toggleable' && ['switch', 'checkbox'].includes(m.role)) mods.toggleable = m;
      else if (!ios && name === row && a.modifiers.some(v => v.$type === 'toggleable') &&
        (t === 'fillMaxWidth' || t === 'width' && m.width === 'max')) continue;
      else if (context === 'toggle' && name === 'TextView' && t === 'weight' && m.weight === 1) continue;
      else if (context === 'toggle' && (name === toggle || name === 'CheckboxView') && t === 'defaultMinSize' && m.minWidth === 48 && m.minHeight === 48) continue;
      else if (t === 'testID') mods.testID = m.testID;
      else if (ios && t === 'disabled') mods.disabled = m.disabled;
      else if (name === 'SpacerView' && t === (ios ? 'frame' : 'size') && typeof m.width === 'number' && typeof m.height === 'number') Object.assign(mods, {width: m.width, height: m.height});
      else if (!ios && name === 'SpacerView' && (t === 'width' || t === 'height') && typeof m[t] === 'number') mods[t] = m[t];
      else if (!ios && name === 'SpacerView' && t === 'weight' && m.weight === 1) mods.flex = true;
      else if (ios && name === 'Button' && t === 'buttonStyle' && ['borderedProminent', 'bordered', 'plain'].includes(m.style)) mods.variant = m.style;
      else fail(name + '.' + t);
    }
    return {f, name, a, mods};
  }

  // ponytail: flat light palette, no glass, elevation, shadows or transition frames.
  // The sizes on iOS were read from an iPhone 17 simulator with iOS 27.2.
  // Material 3 1.5.0-beta01 SwitchTokens, ButtonDefaults, BaselineButtonTokens and ColorLightTokens.
  const fade = (color, alpha) => Math.round((color >>> 24) * alpha) * 0x1000000 + (color & 0xffffff);
  const surfaceColor = 0xfffef7ff;
  function overSurface(color, alpha) {
    let result = 0xff000000;
    for (const shift of [0, 8, 16]) result += Math.round(((color >> shift) & 255) * alpha + ((surfaceColor >> shift) & 255) * (1 - alpha)) << shift;
    return result;
  }
  const track = ios ? 61 : 52, tall = ios ? 28 : 32, touch = ios ? tall : 48;
  const accent = ios ? 0xff0088ff : 0xff6750a4, ink = ios ? 0xff000000 : 0xff1d1b20;
  const box = (x, y, w, h, fill) => ({path: p.box(x, y, w, h, h / 2), fill});
  function tint(part, alpha) {
    for (const op of p.controls.get(part.f).draw) {
      if (op.text != null) op.color = fade(op.color, alpha);
      else op.alpha = (op.alpha ?? 1) * alpha;
    }
    part.parts.forEach(child => tint(child, alpha));
  }

  // SwiftUI wraps the previous modifier, Compose wraps the next one.
  function layout(item, maxW, maxH, foreground = ink) {
    const {mods, name, f} = item;
    const layers = mods.layers;
    if (!layers) return content(item, maxW, maxH, foreground);
    if (ios) layers.reverse();
    function wrap(index, w, h, radius = 0) {
      const m = layers[index];
      if (!m) return content(item, w, h, foreground);
      const t = m.$type;
      const invalid = key => fail(name + '.' + t + '.' + key);
      const number = (v, key) => typeof v === 'number' && isFinite(v) ? v : invalid(key);
      if (t === 'clip' || t === 'clipShape') {
        if (!ios) for (const key in m.shape) {
          if (!['type', 'radius', 'topStart', 'topEnd', 'bottomStart', 'bottomEnd'].includes(key)) invalid('shape.' + key);
        }
        if (ios ? m.shape !== 'roundedRectangle' : m.shape?.type !== 'roundedCorner') invalid('shape');
        if (name === 'ListItemView' && m.shape.topStart != null) {
          mods.corners = ['topStart', 'topEnd', 'bottomEnd', 'bottomStart'].map(k => number(m.shape[k], k));
          return wrap(index + 1, w, h);
        }
        // ponytail: round the painted layers, without masking overflowing descendants.
        return wrap(index + 1, w, h, number(ios ? m.cornerRadius : m.shape.radius, 'radius'));
      }
      const padding = t === 'padding' || t === 'paddingAll';
      const edge = (key, axis) => number(m[key] ?? m[axis] ?? m.all ?? 0, key);
      const left = edge(ios ? 'leading' : 'start', 'horizontal'), right = edge(ios ? 'trailing' : 'end', 'horizontal');
      const top = edge('top', 'vertical'), bottom = edge('bottom', 'vertical');
      const fixed = ['size', 'frame', 'width', 'height'].includes(t);
      const dimension = (key, max) => {
        if (key === 'width' && m.maxWidth === Infinity && isFinite(max)) return max;
        if (!fixed || m[key] == null) return;
        const value = number(m[key], key);
        return ios ? value : Math.min(max, value);
      };
      const width = dimension('width', w), height = dimension('height', h);
      const part = wrap(index + 1, width ?? Math.max(0, w - left - right), height ?? Math.max(0, h - top - bottom), padding ? 0 : radius);
      const draw = p.controls.get(f).draw;
      if (fixed || padding) {
        const stack = !ios && (name === row || name === column);
        const cross = item.a.horizontalAlignment ?? item.a.verticalAlignment;
        const a = m.alignment ?? (!stack ? 'center' : name === row ?
          ({center: 'leading', bottom: 'bottomLeading'})[cross] ?? 'topLeading' :
          ({center: 'top', end: 'topTrailing'})[cross] ?? 'topLeading');
        if (!/^(center|leading|trailing|(?:top|bottom)(?:Leading|Trailing)?)$/.test(a)) invalid('alignment');
        const dx = left + ((width ?? part.width) - part.width) * (/leading/i.test(a) ? 0 : /trailing/i.test(a) ? 1 : 0.5);
        const dy = top + ((height ?? part.height) - part.height) * (/top/.test(a) ? 0 : /bottom/.test(a) ? 1 : 0.5);
        for (const op of draw) {
          const matrix = op.matrix ??= [1, 0, 0, 1, 0, 0];
          matrix[4] += dx;
          matrix[5] += dy;
        }
        for (const child of part.parts) {
          child.x = (child.x ?? 0) + dx;
          child.y = (child.y ?? 0) + dy;
        }
        part.width = width ?? part.width + left + right;
        part.height = height ?? part.height + top + bottom;
      } else if (t === 'alpha' || t === 'opacity') tint(part, number(m.alpha ?? m.value, 'opacity'));
      else {
        const style = m.style ?? m.content;
        if (ios && style?.type !== 'color') invalid('color');
        const color = textColor(ios ? style.color : m.borderColor ?? m.color, name + '.' + t);
        if (t === 'background') draw.unshift({path: p.box(0, 0, part.width, part.height, radius), fill: color});
        else {
          const b = number(m.width ?? m.borderWidth, 'width');
          draw.push({path: p.box(b / 2, b / 2, part.width - b, part.height - b, Math.max(0, radius - b / 2)), stroke: color, width: b});
        }
      }
      return part;
    }
    return wrap(0, maxW, maxH);
  }

  const windows = new WeakMap(), offsets = new WeakMap(), disclosures = new WeakMap();
  function viewport(f, control, parts, width, height, content) {
    const old = offsets.get(f.stateNode.canonical);
    const maxX = Math.max(0, content.width - width), maxY = Math.max(0, content.height - height);
    const scroll = control.scroll = {content, maxX, maxY, minY: 0, inset: {top: 0, bottom: 0},
      x: Math.min(old?.x ?? 0, maxX), y: Math.min(old?.y ?? 0, maxY),
      move(x, y) {
        for (const part of parts) {
          part.x += scroll.x - x;
          part.y += scroll.y - y;
          place(part);
          part.request?.(-part.y, height);
        }
        scroll.x = x;
        scroll.y = y;
      }};
    offsets.set(f.stateNode.canonical, scroll);
    for (const part of parts) {
      part.x = (part.x ?? 0) - scroll.x;
      part.y = (part.y ?? 0) - scroll.y;
      part.request?.(-part.y, height);
    }
  }

  // Both SliderView implementations retain local edits until the value prop changes.
  const sliders = new WeakMap(), slider = f => sliders.get(f.stateNode.canonical);
  p.pans[prefix + 'SliderView'] = {
    accepts: (f, axis) => axis === 'x' && !p.controls.get(f).props.accessibilityState.disabled,
    size: f => slider(f).length,
    begin(f, point) {
      const s = slider(f);
      s.start = ios ? s.fraction : (point.x - view.rect(f).x - s.inset) / s.length;
    },
    move(f, delta) { const s = slider(f); return s.change(s.start + delta); },
    end(f) { slider(f).start = null; },
  };
  function range(f, a, control, width) {
    const {min = 0, max = 1, value = 0, steps = 0} = a;
    if (!(max > min) || steps < 0 || !Number.isInteger(steps) || a.step != null && !(a.step > 0)) fail('SliderView.range');
    const step = ios ? a.step : steps ? (max - min) / (steps + 1) : 0;
    const clamp = v => Math.max(min, Math.min(max, v));
    let s = slider(f);
    if (!s) sliders.set(f.stateNode.canonical, s = {count: 0});
    if (s.prop !== value) {
      if (ios ? !(a.mostRecentEventCount < s.count) : s.start == null) s.value = clamp(value);
      s.prop = value;
    }
    const disabled = control.props.accessibilityState.disabled;
    // Android Slider.kt, SliderTokens: 4 x 44 thumb, 16 track, 6 gap, 4 ticks.
    const height = ios ? 31 : 48, inset = s.inset = ios ? 18.5 : 2;
    const length = s.length = Math.max(1, width - 2 * inset);
    const fraction = s.fraction = (clamp(s.value) - min) / (max - min);
    const x = inset + length * fraction;
    control.props.role = 'slider';
    control.props.accessibilityValue = {min, max, now: clamp(s.value)};
    s.change = fraction => {
      const raw = min + fraction * (max - min);
      const next = clamp(step ? min + Math.round((raw - min) / step) * step : raw);
      if (next === s.value || disabled) return false;
      s.value = next;
      if (!ios || next !== value) view.emit(f, ios ? 'valueChanged' : 'valueChange', ios ? {value: next, eventCount: ++s.count} : {value: next});
      return true;
    };
    if (!ios) control.press = point => s.change((point.x - view.rect(f).x - inset) / length);
    const draw = control.draw;
    if (ios) {
      draw.push(box(0, 13.5, width, 4, 0xffe9e9eb), box(0, 13.5, x, 4, accent), {path: p.box(x - 18.5, 3.5, 37, 24, 12), fill: 0xffffffff, stroke: 0x1a000000, width: 1});
      if (disabled) tint({f, parts: []}, 0.5);
    } else {
      const active = disabled ? fade(ink, 0.38) : accent, inactive = disabled ? fade(ink, 0.12) : 0xffe8def8;
      if (x > 10) draw.push(box(2, 16, x - 10, 16, active));
      if (x < width - 10) draw.push(box(x + 8, 16, width - x - 10, 16, inactive));
      draw.push({path: p.box(x - 2, 2, 4, 44, 2), fill: disabled ? overSurface(ink, 0.38) : active});
      for (let i = steps ? 0 : 1; i <= steps + 1; i++) {
        const tick = 10 + (width - 20) * i / (steps + 1);
        if (Math.abs(x - tick) > 8) draw.push(box(tick - 2, 22, 4, 4, tick < x ? inactive : active));
      }
    }
    return height;
  }

  // ponytail: flat Android vector drawables with solid fills. No groups or resource lookup.
  const vectors = new Map();
  function drawable(uri) {
    if (vectors.has(uri)) return vectors.get(uri);
    const xml = typeof petasosVector === 'function' && petasosVector(uri);
    if (!xml) fail('IconView.source.xml');
    const paths = [];
    let vector;
    for (const match of xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<([\w:.-]+)\b([^>]*)>/g)) {
      const [, tag, body] = match;
      if (!['vector', 'path'].includes(tag)) fail('IconView.xml.' + tag);
      const attrs = {};
      for (const [, key, value] of body.matchAll(/android:([\w]+)\s*=\s*["']([^"']*)["']/g)) {
        const valid = tag === 'vector' ? ['width', 'height', 'viewportWidth', 'viewportHeight', 'tint'] :
          ['pathData', 'fillColor', 'fillAlpha', 'fillType', 'name'];
        if (!valid.includes(key)) fail('IconView.xml.' + tag + '.' + key);
        attrs[key] = value;
      }
      if (tag === 'vector') {
        const dp = value => /^([\d.]+)dp$/.test(value) ? parseFloat(value) : NaN;
        vector = {width: dp(attrs.width), height: dp(attrs.height), vw: +attrs.viewportWidth, vh: +attrs.viewportHeight, paths, tint: attrs.tint};
        if (![vector.width, vector.height, vector.vw, vector.vh].every(n => n > 0)) fail('IconView.xml.dimensions');
      } else {
        if (!attrs.pathData) fail('IconView.xml.pathData');
        const fill = attrs.fillColor;
        const color = fill === '@android:color/white' ? 0xffffffff : fill === '@android:color/black' ? 0xff000000 :
          /^#[a-f\d]{8}$/i.test(fill) ? parseInt(fill.slice(1), 16) : textColor(fill, 'IconView.xml.fillColor');
        paths.push({path: attrs.pathData, fill: color, fillOpacity: Number(attrs.fillAlpha ?? 1), evenOdd: Number(attrs.fillType === 'evenOdd')});
      }
    }
    if (!vector || !paths.length) fail('IconView.xml.vector');
    vectors.set(uri, vector);
    return vector;
  }

  function fontWeight(given, typography) {
    const weight = given == null ? typography ? 500 : 400 : ({ultraLight: 100, thin: 200, light: 300, normal: 400, regular: 400, medium: 500, semibold: 600, bold: 700, heavy: 800, black: 900})[given] ?? Number(given);
    if (!Number.isInteger(weight) || weight < 100 || weight > 900 || weight % 100) fail('TextView.fontWeight.' + given);
    return weight;
  }

  function textField({f, a, mods, name}, control, children, maxW) {
    const {props} = control, state = props.accessibilityState;
    const shared = p.uiStates?.get(ios ? a.text : a.value);
    if (typeof shared?.getValue() !== 'string') fail(name + '.ObservableState');
    const text = shared.getValue();
    let placeholder = a.placeholder, placeholderColor;
    props.role = 'textbox';
    props.accessibilityLabel = mods.accessibilityLabel?.label;
    props.multiline = ios ? a.axis === 'vertical' : !a.singleLine;
    props.secureTextEntry = name === 'SecureFieldView' || a.visualTransformation === 'password';
    props.editable = !state.disabled && !a.readOnly;
    if (a.visualTransformation && !props.secureTextEntry) fail(name + '.visualTransformation.' + a.visualTransformation);
    if (a.axis && !['vertical', 'horizontal'].includes(a.axis)) fail(name + '.axis.' + a.axis);
    for (const key in a.keyboardOptions) {
      if (key === 'imeAction' || props.secureTextEntry && ['keyboardType', 'autoCorrectEnabled'].includes(key)) continue;
      fail(name + '.keyboardOptions.' + key);
    }
    // BasicTextField's universal decoration is a Box with a placeholder and an inner field.
    // The native field paints both. Keep the decoration fibers out of hit testing.
    function decoration(child, parent) {
      const item = read(child), n = item.name, kids = view.children(child);
      if (n === 'SlotView' && item.a.slotName === 'decorationBox' && parent === name ||
          n === 'PlaceholderView' && parent === 'BoxView' || n === 'InnerTextFieldView' && parent === 'BoxView') {
        if (item.a.modifiers?.length) fail(n + '.' + item.a.modifiers[0].$type);
      } else if (n === 'BoxView' && parent === 'SlotView' && item.mods.fill && !item.mods.layers && !item.mods.tap) props.accessibilityLabel = item.mods.label;
      else if (n === 'TextView' && parent === 'PlaceholderView') {
        placeholder = item.a.text;
        placeholderColor = item.a.color;
        for (const key in item.a) if (item.a[key] != null && !['text', 'color', 'children', 'modifiers', 'onGlobalEvent', 'ref'].includes(key)) fail(n + '.' + key);
        for (const m of item.a.modifiers ?? []) if (m.$type !== 'fillMaxWidth') fail(n + '.' + m.$type);
      } else fail(name + '.' + n);
      p.controls.set(child, {props: {style: {display: 'none'}}, draw: []});
      kids.forEach(kid => decoration(kid, n));
    }
    children.forEach(child => decoration(child, name));
    props.placeholder = placeholder;
    control.input = {
      text, clear: () => shared.setValue({value: ''}),
      focus: value => view.emit(f, ios ? 'focusChange' : 'focusChanged', {value}),
      submit() {
        if (mods.onSubmit) view.emit(f, 'globalEvent', {onSubmit: {}});
        if (a.onKeyboardAction) view.emit(f, 'keyboardAction', {action: a.keyboardOptions?.imeAction ?? 'done', value: text});
      },
      change(next) {
        if (!props.editable) return;
        if (!props.multiline) next = next.replace(/[\r\n]/g, '');
        // ponytail: UTF-16 limit without splitting a surrogate pair. No grapheme segmentation.
        if (a.maxLength != null) next = next.slice(0, a.maxLength).replace(/[\uD800-\uDBFF]$/, '');
        if (next === text) return;
        shared.setValue({value: next});
        const selection = {start: next.length, end: next.length};
        view.emit(f, ios ? 'textChange' : 'valueChange', ios ? {value: next} : {text: next, selection});
      },
    };
    const size = mods.font?.size ?? (ios ? 17 : 14), weight = fontWeight(mods.font?.weight);
    const style = mods.foregroundStyle?.style;
    if (style && style.type !== 'color') fail(name + '.foregroundStyle.' + style.type);
    const color = text ? style?.color : placeholderColor;
    const label = text && props.secureTextEntry ? '•'.repeat(text.length) : text || placeholder || '';
    const metrics = paragraph(control, label, size, weight, color == null ? ios && !text ? 0xffc4c4c6 : ink : textColor(color), 0, maxW, props.multiline ? a.maxLines : 1);
    const width = isFinite(maxW) ? maxW : metrics.width;
    // UITextField is a little higher than its text.
    const height = Math.max(metrics.height, (a.minLines ?? 1) * measure('M', size, weight).height) + (ios && !props.multiline ? 5 / 3 : 0);
    return {f, width, height, parts: []};
  }

  function recycledRows({f, name, a}, children, maxW) {
    let height = 0;
    if (children.length !== 1 || kind(children[0]) !== pool) fail(name + '.children');
    const group = layout(read(children[0]), maxW, Infinity);
    const {itemKeys, estimatedItemSize, revision} = a;
    let cache = windows.get(f.stateNode.canonical);
    if (cache?.revision !== revision || !cache) {
      cache = {revision, sizes: new Map()};
      windows.set(f.stateNode.canonical, cache);
    }
    // The pool is in slot order, not data order. Keep measured heights by item key.
    const mounted = new Map();
    for (const part of group.parts) {
      const slot = view.props(part.f);
      if (slot.revision !== revision || itemKeys[slot.index] !== slot.itemKey) fail(name + '.revision');
      cache.sizes.set(slot.itemKey, part.height);
      mounted.set(slot.index, part);
    }
    const ends = itemKeys.map((key, i) => {
      if (mounted.has(i)) mounted.get(i).y = height;
      height += cache.sizes.get(key) ?? estimatedItemSize;
      return height;
    });
    group.height = height;
    function request(top, size) {
      const first = ends.findIndex(y => y > top);
      if (first < 0 || top + size <= 0) return;
      let last = first;
      while (last + 1 < ends.length && ends[last] < top + size) last++;
      if (cache.first === first && cache.last === last) return;
      Object.assign(cache, {first, last});
      view.emit(f, 'windowChange', {first, last, revision});
    }
    return {f, width: maxW, height, parts: [group], request};
  }

  function listItem({f, name, a, mods}, control, children, maxW) {
    const {props} = control, state = props.accessibilityState, parts = [];
    let width, height;
    const colors = a.colors ?? {}, slots = {};
    for (const key in colors) if (!['containerColor', 'contentColor', 'supportingContentColor', 'leadingContentColor', 'trailingContentColor'].includes(key)) fail(name + '.colors.' + key);
    for (const child of children) {
      const slot = view.props(child).slotName;
      if (kind(child) !== 'SlotView' || !['headlineContent', 'supportingContent', 'leadingContent', 'trailingContent'].includes(slot) || slots[slot]) fail(name + '.slot.' + slot);
      slots[slot] = child;
    }
    if (!slots.headlineContent) fail(name + '.headlineContent');
    // ListItem.kt measures accessories first. ListTokens sets the minimum for each line count.
    let available = Math.max(0, maxW - 32);
    function slot(key, color) {
      if (!slots[key]) return;
      const tint = colors[color] == null ? color === 'contentColor' ? ink : 0xff49454f : textColor(colors[color]);
      const part = layout(read(slots[key]), available, Infinity, tint);
      parts.push(part);
      return part;
    }
    const leading = slot('leadingContent', 'leadingContentColor');
    const start = leading ? leading.width + 16 : 0;
    available = Math.max(0, available - start);
    const trailing = slot('trailingContent', 'trailingContentColor');
    const end = trailing ? trailing.width + 16 : 0;
    available = Math.max(0, available - end);
    const title = slot('headlineContent', 'contentColor'), support = slot('supportingContent', 'supportingContentColor');
    const body = title.height + (support?.height ?? 0);
    const multi = support && p.controls.get(support.parts[0].f).draw.filter(op => op.text).length > 1;
    width = isFinite(maxW) ? maxW : start + end + 32 + Math.max(title.width, support?.width ?? 0);
    height = Math.max(multi ? 88 : support ? 72 : 56, Math.max(body, leading?.height ?? 0, trailing?.height ?? 0) + (multi ? 24 : 16));
    const y = h => multi ? 12 : (height - h) / 2;
    if (leading) Object.assign(leading, {x: 16, y: y(leading.height)});
    if (trailing) Object.assign(trailing, {x: width - end, y: y(trailing.height)});
    Object.assign(title, {x: 16 + start, y: y(body)});
    if (support) Object.assign(support, {x: title.x, y: title.y + title.height});
    props.role = 'listitem';
    const rotation = trailing && view.props(trailing.parts[0].f).modifiers?.find(m => m.$type === 'graphicsLayer')?.rotationZ;
    if (rotation) state.expanded = rotation.targetValue === 180;
    const [tl, tr, br, bl] = mods.corners ?? [0, 0, 0, 0], w = width, h = height;
    control.draw.push({path: `M${tl} 0H${w-tr}Q${w} 0 ${w} ${tr}V${h-br}Q${w} ${h} ${w-br} ${h}H${bl}Q0 ${h} 0 ${h-bl}V${tl}Q0 0 ${tl} 0Z`,
      fill: a.colors?.containerColor == null ? surfaceColor : textColor(a.colors.containerColor)});
    return {f, width, height, parts};
  }

  function stack({f, name, a, mods}, control, children, maxW, maxH) {
    const {props} = control, parts = [];
    let width, height;
    const horizontal = name === row, main = horizontal ? 'width' : 'height', cross = horizontal ? 'height' : 'width';
    const arrangement = horizontal ? a.horizontalArrangement : a.verticalArrangement;
    if (arrangement && Object.keys(arrangement).some(k => k !== 'spacedBy')) fail(name + '.arrangement.' + Object.keys(arrangement).join(','));
    if (arrangement && typeof arrangement.spacedBy !== 'number') fail(name + '.arrangement');
    const gap = a.spacing ?? arrangement?.spacedBy ?? 0; // UniversalLayout.swift stackSpacings
    const align = a.alignment ?? a.verticalAlignment ?? a.horizontalAlignment ?? (ios ? 'center' : undefined);
    if (align && !['leading', 'trailing', 'top', 'bottom', 'start', 'end', 'center'].includes(align)) fail(name + '.alignment.' + align);
    const limit = mods.scroll ? Infinity : horizontal ? maxW : maxH;
    let used = gap * Math.max(0, children.length - 1), breadth = 0;
    // ponytail: a single pass over fixed children, then divide spare space equally between flexible spacers.
    for (const child of children) {
      const left = Math.max(0, limit - used);
      const part = layout(read(child), horizontal ? left : maxW, horizontal ? maxH : left);
      if (part.flex) part[main] = part.min ?? 0;
      used += part[main];
      breadth = Math.max(breadth, part[cross]);
      parts.push(part);
    }
    const count = parts.filter(c => c.flex).length;
    let at = 0;
    for (const c of parts) {
      if (c.flex && isFinite(limit)) c[main] += Math.max(0, limit - used) / count;
      const offset = (breadth - c[cross]) * (align === 'center' ? 0.5 : ['trailing', 'bottom', 'end'].includes(align) ? 1 : 0);
      c.x = horizontal ? at : offset;
      c.y = horizontal ? offset : at;
      at += c[main] + gap;
    }
    const length = parts.length ? at - gap : 0;
    width = mods.fill && isFinite(maxW) ? maxW : horizontal ? length : breadth;
    height = mods.fillHeight && isFinite(maxH) ? maxH : horizontal ? breadth : length;
    if (mods.scroll) {
      const full = {width, height};
      width = Math.min(width, maxW);
      height = Math.min(height, maxH);
      props.accessible = true;
      viewport(f, control, parts, width, height, full);
    }
    return {f, width, height, parts};
  }

  function content(item, maxW, maxH, foreground) {
    const {f, name, a, mods} = item, children = view.children(f);
    const state = {disabled: a.enabled === false || !!mods.disabled || !!a.readOnly};
    const props = {testID: mods.testID ?? a.testID, accessibilityState: state};
    const control = {props, draw: []};
    p.controls.set(f, control);
    if (mods.tap) control.press = () => view.emit(f, 'globalEvent', ios ? {[mods.tap]: {}} : {payload: [mods.tap, {}]});
    let width = 0, height = 0, parts = [];
    if (name === 'HostView') fail('nested HostView');
    if (a.resolvesChildPercentages === false) fail(name + '.resolvesChildPercentages');
    if (['TextView', toggle, 'CheckboxView', 'SpacerView', 'ImageView', 'IconView'].includes(name) && children.length) fail(name + '.children');
    if (presentations.names.includes(name)) return presentations.layout(item, control, children, maxW, maxH);
    if (name === 'RNHostView') {
      if (children.length > 1) fail(name + '.children');
      if (!children.length) return {f, width, height, parts};
      const child = children[0];
      if (ios && child.type.startsWith(prefix) && kind(child) !== 'HostView') {
        // RNHostView.swift renders pure SwiftUI accessories at their natural size.
        const part = layout(read(child), maxW, maxH);
        parts.push(part);
        width = part.width;
        height = part.height;
      } else {
        // Let Yoga measure the real subtree. Its fibers stay in the ordinary RN event path.
        const fitW = a.matchContentsHorizontal || !isFinite(maxW);
        const fitH = a.matchContentsVertical || !isFinite(maxH);
        fabric.setNativeProps(f.stateNode.node, {position: 'absolute', width: fitW ? 'auto' : maxW,
          height: fitH ? 'auto' : maxH, maxWidth: isFinite(maxW) ? maxW : undefined, alignItems: fitW ? 'flex-start' : 'stretch'});
        previous.delete(f.stateNode);
        const measured = view.rect(child);
        width = fitW ? measured.width : maxW;
        height = fitH ? measured.height : maxH;
      }
    } else if (inputs.includes(name)) {
      return textField(item, control, children, maxW);
    } else if (name === 'InnerTextFieldView' || name === 'PlaceholderView') fail(name + ' outside BasicTextFieldView');
    else if (name === 'SliderView') {
      if (children.length) fail(name + '.children');
      if (!isFinite(maxW)) fail(name + '.unboundedWidth');
      width = maxW;
      height = range(f, a, control, width);
    } else if (name === dataList) {
      return recycledRows(item, children, maxW);
    } else if (name === 'ScrollViewComponent') {
      if (children.length !== 1 || ![row, column].includes(kind(children[0]))) fail(name + '.children');
      if (a.axes && !['vertical', 'horizontal'].includes(a.axes)) fail(name + '.axes.' + a.axes);
      // ponytail: only resting frames. Indicators are transient.
      const horizontal = a.axes === 'horizontal';
      const child = layout(read(children[0]), horizontal ? Infinity : maxW, horizontal ? maxH : Infinity);
      parts.push(child);
      width = isFinite(maxW) ? maxW : child.width;
      height = horizontal || !isFinite(maxH) ? child.height : maxH;
      props.accessible = true;
      viewport(f, control, parts, width, height, {width: child.width, height: child.height});
    } else if (name === 'DisclosureGroupView' || name === 'AnimatedVisibilityView') {
      let open = a.visible;
      if (ios) {
        // DisclosureGroupView.swift only synchronizes @State when the prop changes.
        const value = a.isExpanded ?? true;
        let local = disclosures.get(f.stateNode.canonical);
        if (!local || local.value !== value) disclosures.set(f.stateNode.canonical, local = {value, open: value});
        open = local.open;
        if (!children.length || view.props(children[0]).name !== 'label') fail(name + '.label');
        const label = layout(read(children[0]), Math.max(0, maxW - 24), maxH, accent);
        width = isFinite(maxW) ? maxW : label.width + 24;
        height = label.height + 8;
        parts.push({...label, y: (height - label.height) / 2});
        const header = p.controls.get(label.f);
        Object.assign(header.props, {role: 'button', accessible: true, accessibilityState: {expanded: open}});
        header.press = () => {
          local.open = !open;
          if (local.open !== value) view.emit(f, 'isExpandedChange', {isExpanded: local.open});
          return true;
        };
        header.draw.push({image: 'sf:' + (open ? 'chevron.down' : 'chevron.right') + ':14:0', fit: 'symbol',
          rect: [width - 11, (label.height - 14) / 2, 13, 14], tint: ink});
        parts[0].width = width;
      } else {
        for (const key of ['enterTransition', 'exitTransition']) for (const transition of a[key] ?? []) {
          if (!['expandVertically', 'shrinkVertically', 'fadeIn', 'fadeOut'].includes(transition.type) || Object.keys(transition).length !== 1) fail(name + '.' + key + '.' + transition.type);
        }
      }
      for (const child of children.slice(ios ? 1 : 0)) {
        const part = layout(read(child), maxW, maxH);
        parts.push({...part, x: ios ? Math.max(0, (width - part.width) / 2) : 0, y: height, hidden: !open});
        if (open) {
          width = Math.max(width, part.width);
          height += part.height;
        } else p.controls.get(child).props.style = {display: 'none'};
      }
    } else if (name === 'SlotView' && (!ios || a.name === 'label')) {
      if (children.length !== 1) fail(name + '.children');
      const child = layout(read(children[0]), maxW, maxH, foreground);
      parts.push(child);
      width = child.width;
      height = child.height;
    } else if ([pool, cell, 'ListView', 'ListForEachView', 'FormView', 'LazyColumnView', 'SectionView', 'SlotView'].includes(name)) {
      const scroll = ['FormView', 'LazyColumnView', 'ListView'].includes(name);
      const slot = a.name ?? a.slotName;
      if (name === 'SlotView' && slot !== 'content') fail(name + '.' + slot);
      const pad = a.contentPadding ?? {};
      for (const key in pad) if (!['start', 'top', 'end', 'bottom'].includes(key)) fail(name + '.contentPadding.' + key);
      if (a.verticalArrangement && Object.keys(a.verticalArrangement).some(k => k !== 'spacedBy')) fail(name + '.verticalArrangement');
      // The space between two sections, and above a form that begins without a title, was not measured.
      const form = ios && name === 'FormView', titled = form && children[0] && view.props(children[0]).title;
      const left = pad.start ?? (ios && scroll ? 16 : 0), top = pad.top ?? (ios && scroll && !titled ? 16 : 0);
      const gap = a.verticalArrangement?.spacedBy ?? 0;
      width = maxW;
      height = top;
      if (a.title) {
        props.accessibilityLabel = a.title;
        control.draw.push(p.label(a.title, 17, 0xff8a8a8e, [20, 0, 0, 40], {weight: 600, left: true}));
        height += 40;
      }
      const rows = [];
      for (const child of children) {
        const formRow = ios && !['SectionView', 'SlotView', dataList, 'ListForEachView', cell].includes(kind(child));
        if (kind(child) === dataList && !scroll) fail(name + '.' + dataList);
        const inset = formRow ? 20 : 0;
        const part = layout(read(child), Math.max(0, width - left - (pad.end ?? left) - 2 * inset), Infinity);
        const h = formRow ? Math.max(52, part.height + (kind(child) === toggle ? 24 : 30)) : part.height;
        if (parts.length) height += gap;
        if (formRow) rows.push([height, h]);
        parts.push({...part, x: left + inset, y: height + (h - part.height) / 2});
        height += h;
      }
      // The rows of a section are on one card, with a line between them.
      if (rows.length) {
        const [[from]] = rows, [last, h] = rows.at(-1), w = width - left * 2;
        control.draw.unshift({path: p.box(left, from, w, last + h - from, 26), fill: 0xffffffff}, ...rows.slice(1).map(([y]) => ({path: `M${left + 20} ${y}H${left + w - 20}`, stroke: 0xffe6e6e6, width: 1})));
      }
      if (form) control.draw.unshift({path: p.box(0, 0, width, isFinite(maxH) ? maxH : height), fill: 0xfff2f2f7});
      height += pad.bottom ?? top;
      if (scroll) {
        props.role = 'list';
        const full = height;
        height = isFinite(maxH) ? maxH : full;
        viewport(f, control, parts, width, height, {width, height: full});
      }
    } else if (name === 'ListItemView') {
      return listItem(item, control, children, maxW);
    } else if (mods.toggleable) {
      // Switch has a weighted leading label. Checkbox has a trailing label and wraps its content.
      const checkbox = mods.toggleable.role === 'checkbox';
      const [labelView, buttonView] = checkbox ? [children[1], children[0]] : children;
      if (children.length !== 2 || kind(labelView) !== 'TextView' || kind(buttonView) !== (checkbox ? 'CheckboxView' : toggle)) fail('RowView.toggleable.children');
      const gap = a.horizontalArrangement?.spacedBy;
      if (typeof gap !== 'number' || a.verticalAlignment !== 'center') fail('RowView.toggleable');
      const thumb = layout(read(buttonView, 'toggle'), maxW, maxH);
      const label = layout(read(labelView, checkbox ? undefined : 'toggle'), Math.max(0, maxW - thumb.width - gap), maxH);
      width = !checkbox && isFinite(maxW) ? maxW : label.width + gap + thumb.width;
      height = Math.max(label.height, thumb.height);
      parts = [{...label, x: checkbox ? thumb.width + gap : 0, y: (height - label.height) / 2},
        {...thumb, x: checkbox ? 0 : width - thumb.width, y: (height - thumb.height) / 2}];
      props.role = mods.toggleable.role;
      const passive = p.controls.get(buttonView);
      props.testID = passive.props.testID;
      passive.props = {};
      props.accessibilityLabel = view.props(labelView).text;
      state.checked = mods.toggleable.value;
      state.disabled = !mods.toggleable.enabled;
      control.press = () => view.emit(f, 'globalEvent', {payload: ['toggleable', {}]});
    } else if (name === column || name === row || name === 'GroupView') {
      return stack(item, control, children, maxW, maxH);
    } else if (name === 'SpacerView') {
      width = mods.width ?? 0;
      height = mods.height ?? 0;
    } else if (name === 'BoxView') {
      if (mods.label != null || mods.fill) fail(name + (mods.fill ? '.fillMaxWidth' : '.semantics'));
      if (children.length !== 1 || kind(children[0]) !== 'IconView') fail('BoxView.children');
      const icon = layout(read(children[0]), maxW, maxH);
      parts.push(icon);
      width = icon.width;
      height = icon.height;
    } else if (name === 'ImageView' || name === 'IconView') {
      const style = mods.foregroundStyle?.style;
      if (style && style.type !== 'color') fail(name + '.foregroundStyle.' + style.type);
      const uri = a.source?.uri;
      if (ios && !a.systemName) fail('ImageView.systemName');
      if (!ios && !uri) fail('IconView.source');
      const vector = !ios && (/\.xml$/i.test(uri) || a.source.type === 'xml') ? drawable(uri) : null;
      if (mods.rotation != null && !vector) fail('IconView.graphicsLayer.rotationZ');
      // Image/index.tsx supplies 24pt. Square symbol bounds were not measured.
      // Material Icon.kt uses painter intrinsic size, falling back to SmallIconButtonTokens.IconSize.
      const size = mods.font?.size ?? a.size;
      width = height = size ?? 24;
      if (!ios && size == null) {
        width = vector?.width ?? a.source.width ?? width;
        height = vector?.height ?? a.source.height ?? height;
      }
      props.role = 'image';
      props.accessible = true;
      props.accessibilityLabel = a.contentDescription;
      if (a.useTapGesture) control.press = () => view.emit(f, 'tap', {});
      const color = style?.color ?? a.tint;
      const tint = color != null ? textColor(color) : a.inheritTint === false ? undefined : foreground;
      if (vector) {
        if (tint == null && vector.tint != null) fail('IconView.xml.tint');
        const sign = mods.rotation ? -1 : 1;
        const matrix = [sign * width / vector.vw, 0, 0, sign * height / vector.vh, mods.rotation ? width : 0, mods.rotation ? height : 0];
        for (const path of vector.paths) control.draw.push({...path, matrix, fill: tint ?? path.fill});
      } else control.draw.push({image: ios ? 'sf:' + a.systemName + ':' + width + ':0' : uri,
        fit: ios ? 'symbol' : 'contain', rect: [0, 0, width, height], ...(tint != null && {tint})});
    } else if (name === 'CheckboxView') {
      const checked = state.checked = a.value ?? false;
      props.role = 'checkbox';
      if (a.nativeClickable !== false) control.press = () => view.emit(f, 'checkedChange', {value: !checked});
      // Checkbox.kt draws a 20dp square, 2dp stroke, with the styling fix flag off.
      width = height = touch;
      const color = state.disabled ? fade(ink, 0.38) : checked ? accent : 0xff49454f;
      if (checked) {
        control.draw.push({path: p.box(14, 14, 20, 20, 2), fill: color},
          {path: 'M18 24L22 28L30 20', stroke: state.disabled ? surfaceColor : 0xffffffff, width: 2, cap: 2});
      } else control.draw.push({path: p.box(15, 15, 18, 18, 1), stroke: color, width: 2});
    } else if (name === toggle) {
      // ToggleView.swift's binding getter and SwitchView.kt both read the controlled prop.
      // Emit the proposed value only. A later React commit decides what appears on screen.
      if (ios && a.isOn == null) fail('ToggleView.uncontrolled');
      const checked = state.checked = a.isOn ?? a.value ?? false;
      props.role = 'switch';
      if (a.nativeClickable !== false) control.press = () => view.emit(f, ios ? 'isOnChange' : 'checkedChange', ios ? {isOn: !checked} : {value: !checked});
      // Without a label SwiftUI still keeps the gap in front of the switch.
      width = ios ? track + 8 : track;
      height = touch;
      if (a.label != null) {
        props.accessibilityLabel = a.label;
        // A long label goes on in the next line.
        const label = paragraph(control, a.label, 17, 400, ink, 0, Math.max(0, maxW - track - 8));
        width = isFinite(maxW) ? maxW : label.width + 8 + track;
        height = Math.max(height, label.height);
        for (const op of control.draw) op.rect[1] += (height - label.height) / 2;
      }
      const x = width - track;
      const y = (height - tall) / 2, d = ios ? 24 : checked ? 24 : 16, long = ios ? 37 : d, inset = (tall - d) / 2;
      const disabled = state.disabled;
      const outline = disabled ? overSurface(ink, 0.12) : 0xff79747e;
      const rail = ios ? checked ? 0xff34c759 : 0xffc6c6c8 : checked && !disabled ? accent : outline;
      const thumb = ios ? 0xffffffff : checked ? disabled ? surfaceColor : 0xffffffff : disabled ? overSurface(ink, 0.38) : outline;
      control.draw.push(box(x, y, track, tall, rail));
      if (!ios && !checked) control.draw.push(box(x + 2, y + 2, track - 4, tall - 4, disabled ? overSurface(0xffe6e0e9, 0.12) : 0xffe6e0e9));
      control.draw.push(box(x + (checked ? track - long - inset : inset), y + inset, long, d, thumb));
      if (ios && disabled) mods.opacity = 0.5;
    } else if (ios && name === 'Button' && mods.variant === 'plain' && children.length === 1 && kind(children[0]) === row) {
      const child = layout(read(children[0]), maxW, maxH);
      parts.push(child);
      width = child.width;
      height = child.height;
      props.role = 'button';
      props.accessible = true;
      control.press = () => view.emit(f, 'buttonPress', {});
      if (state.disabled) mods.opacity = 0.5;
    } else if (buttons.includes(name)) {
      const custom = children.length === 1 && kind(children[0]) === 'TextView';
      if (!custom && (!ios || children.length)) fail(name + '.children');
      const label = custom ? view.props(children[0]).text : a.label;
      if (typeof label !== 'string') fail(name + '.label');
      props.role = 'button';
      props.accessibilityLabel = label;
      control.press = () => view.emit(f, ios ? 'buttonPress' : 'buttonPressed', {});
      const plain = ios ? mods.variant === 'plain' : name === 'TextButton';
      const outlined = ios ? mods.variant === 'bordered' : name === 'OutlinedButton';
      const pad = ios ? plain ? 0 : 12 : plain ? 12 : 24;
      const color = ios ? plain ? ink : outlined ? accent : 0xffffffff :
        state.disabled ? fade(0xff49454f, 0.38) : plain ? accent : outlined ? 0xff49454f : 0xffffffff;
      const child = custom ? layout(read(children[0]), Math.max(0, maxW - pad * 2), maxH, color) : measure(label, 17, 400);
      width = Math.min(maxW, Math.max(ios ? 0 : 58, child.width + pad * 2));
      const h = ios ? child.height + (plain ? 0 : 14) : Math.max(40, child.height + 16);
      height = ios ? h : Math.max(touch, h);
      const y = (height - h) / 2;
      if (ios && state.disabled) mods.opacity = 0.5;
      if (outlined && !ios) control.draw.push({path: p.box(0.5, y + 0.5, width - 1, h - 1, (h - 1) / 2),
        stroke: fade(0xffcac4d0, state.disabled ? 0.1 : 1), width: 1});
      else if (!plain) control.draw.push(box(0, y, width, h, outlined ? 0xffe9e9eb : !ios && state.disabled ? fade(ink, 0.1) : accent));
      if (!custom) control.draw.push({text: label, size: 17, color, rect: [0, 0, width, h]});
      else parts.push({...child, x: (width - child.width) / 2, y: (height - child.height) / 2});
    } else {
      if (name !== 'TextView') fail(name + ' outside supported parent');
      // TextView.kt passes TextStyle.Default explicitly, including inside Button. SpanStyle defaults to 14sp.
      if (a.typography && a.typography !== 'titleMedium') fail(name + '.typography.' + a.typography);
      const text = control.text = a.text ?? '', size = mods.font?.size ?? a.fontSize ?? (ios ? 17 : a.typography ? 16 : 14);
      const given = mods.font?.weight ?? a.fontWeight;
      const weight = fontWeight(given, a.typography);
      props.role = 'text';
      const style = mods.foregroundStyle?.style;
      if (style && style.type !== 'color') fail('TextView.foregroundStyle.' + style.type);
      const color = style?.color ?? a.color;
      const alignment = mods.multilineTextAlignment?.alignment ?? a.textAlign ?? 'start';
      const align = ({start: 0, leading: 0, center: 0.5, trailing: 1, end: 1})[alignment];
      if (typeof align !== 'number') fail('TextView.textAlign.' + alignment);
      const limit = mods.lineLimit?.limit ?? a.maxLines;
      if (limit != null && !(Number.isInteger(limit) && limit > 0)) fail('TextView.' + (ios ? 'lineLimit' : 'maxLines'));
      ({width, height} = paragraph(control, text, size, weight, color == null ? foreground : textColor(color), align, maxW, limit, a.typography ? 24 : undefined));
      if (mods.fill && isFinite(maxW)) width = maxW;
    }
    if (mods.opacity != null) tint({f, parts}, mods.opacity);
    return {f, width, height, parts, flex: name === 'SpacerView' && (mods.flex || ios && mods.width == null), min: a.minLength};
  }

  const previous = new WeakMap(), reported = new WeakMap();
  let didLayout = false;
  function place({f, width, height, parts, x = 0, y = 0, hidden = false, sheet}, parent) {
    if (sheet) {
      const origin = view.rect(parent);
      x = -origin.x;
      y = sheet.y - origin.y;
      width = device.width;
      height = sheet.tall;
    }
    const frame = {position: 'absolute', display: hidden ? 'none' : 'flex', left: x, top: y, width, height, ...(sheet && {transform: [{scale: sheet.scale}], overflow: 'hidden'}), ...(p.controls.get(f)?.scroll && {overflow: 'hidden'})}, key = JSON.stringify(frame);
    if (previous.get(f.stateNode) !== key) {
      fabric.setNativeProps(f.stateNode.node, frame);
      previous.set(f.stateNode, key);
    }
    if (kind(f) === 'RNHostView' && view.props(f).onLayout && reported.get(f.stateNode.canonical) !== key) {
      reported.set(f.stateNode.canonical, key);
      view.emit(f, 'layout', {layout: {x, y, width, height}});
      didLayout = true;
    }
    parts.forEach(child => place(child, f));
  }
  for (const name of Object.keys(allowed)) {
    if (name === 'HostView') continue;
    p.views[prefix + name] = f => {
      if (!p.controls.has(f)) fail(name + ' outside HostView');
      return false;
    };
    // The host breaks a line that is a rounding error wider than its box, so give each text a point more on both sides.
    p.draws[prefix + name] = f => p.controls.get(f)?.draw.map(op => op.text == null ? op : {...op, rect: [op.rect[0] - 1, op.rect[1], op.rect[2] + 2, op.rect[3]]});
  }
  p.views[prefix + 'HostView'] = f => {
    const {a} = read(f), rect = view.rect(f), children = view.children(f);
    if (a.pointerEvents && !(a.pointerEvents === 'none' && children.every(c => /BottomSheetView$/.test(kind(c))))) fail('HostView.pointerEvents');
    if (a.layoutDirection && a.layoutDirection !== 'leftToRight') fail('HostView.layoutDirection.' + a.layoutDirection);
    // Both hosts overlay their children at the leading edge.
    // ponytail: use the last Yoga frame on unmatched axes. No viewport fallback or percentage resolution.
    const content = children.map(child => layout(read(child), a.matchContentsHorizontal ? Infinity : rect.width, a.matchContentsVertical ? Infinity : rect.height));
    const width = !ios && !a.matchContentsHorizontal ? rect.width : Math.max(0, ...content.map(c => c.width));
    const height = !ios && !a.matchContentsVertical ? rect.height : Math.max(0, ...content.map(c => c.height));
    const key = JSON.stringify([width, height, a.matchContentsHorizontal, a.matchContentsVertical]);
    const changed = previous.get(f.stateNode) !== key;
    if (changed) {
      previous.set(f.stateNode, key);
      if (a.matchContentsHorizontal || a.matchContentsVertical) fabric.setNativeProps(f.stateNode.node, {
        ...(a.matchContentsHorizontal && {width}), ...(a.matchContentsVertical && {height}),
      });
    }
    didLayout = false;
    content.forEach(child => place(child, f));
    if (changed && a.onLayoutContent) view.emit(f, 'layoutContent', {width, height});
    return presentations.pending() || didLayout || changed && !!a.onLayoutContent;
  };
}
