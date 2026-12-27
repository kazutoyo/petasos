// Native menus and sheets share the driver's presented-view hit testing and outside taps.
function expoUIPresentations({p, view, ios, kind, layout, read, fail, allowed, events, fields, textColor, measure}) {
  const picker = ios ? 'PickerView' : 'ExposedDropdownMenuBoxView';
  const sheet = ios ? 'BottomSheetView' : 'ModalBottomSheetView';
  const selections = new WeakMap();
  let popup, sent = false;
  const presented = p.presented, outside = p.outside;
  const current = p.popup = () => popup && view.find(popup.tag);
  p.presented = () => current() ?? presented?.();
  p.outside = (f, point) => {
    const top = current();
    if (!top) return outside?.(f, point);
    if (f && view.within(f, top)) return false;
    popup.dismiss();
    return true;
  };
  p.dismissPopup = () => {
    if (!current()) return false;
    popup.dismiss(true);
    return true;
  };
  if (ios) {
    events.BottomSheetView = ['IsPresentedChange', 'Dismiss'];
    allowed.BottomSheetView = 'isPresented fitToContents onIsPresentedChange onDismiss';
    allowed.GroupView = '';
    Object.assign(fields, {presentationDragIndicator: ['visibility'], presentationDetents: ['detents'], presentationBackground: ['style']});
    events.PickerView = 'SelectionChange';
    allowed.PickerView = 'selection onSelectionChange';
    Object.assign(fields, {tag: ['tag'], pickerStyle: ['style']});
  } else {
    events.ModalBottomSheetView = 'DismissRequest';
    allowed.ModalBottomSheetView = 'onDismissRequest showDragHandle skipPartiallyExpanded initialFullyExpanded properties scrimColor containerColor';
    fields.fillMaxHeight = [];
    Object.assign(events, {ExposedDropdownMenuBoxView: 'ExpandedChange', ExposedDropdownMenuView: 'DismissRequest',
      SelectableDropdownMenuItemView: 'ItemPressed'});
    Object.assign(allowed, {ExposedDropdownMenuBoxView: 'expanded onExpandedChange', ExposedDropdownMenuView: 'expanded onDismissRequest',
      SelectableDropdownMenuItemView: 'selected enabled colors onItemPressed', TextFieldView: 'readOnly enabled variant onFocusChanged'});
    Object.assign(fields, {menuAnchor: [], onVisibilityChanged: ['eventListener']});
  }
  function modifier(name, t, m, mods) {
    if (ios && name === 'GroupView' && ['presentationDragIndicator', 'presentationDetents', 'presentationBackground'].includes(t)) mods[t] = m;
    else if (!ios && name === 'ColumnView' && t === 'fillMaxHeight') mods.fillHeight = true;
    else if (ios && name === picker && t === 'pickerStyle' && m.style === 'menu') mods.menu = true;
    else if (ios && name === picker && t === 'accessibilityLabel') mods.label = m.label;
    else if (!ios && name === 'TextFieldView' && ['menuAnchor', 'onVisibilityChanged'].includes(t)) mods[t] = true;
    else if (!ios && name === 'TextFieldView' && t === 'semantics') mods.label = m.contentDescription;
    else return false;
    return true;
  }
  function bottomSheet({a, f}, control, children) {
    const tag = view.tag(f), {width, height, insets} = p.device;
    const result = {f, width: 0, height: 0, parts: []};
    const hide = control.hide = () => {
      if (popup?.tag === tag) popup = null;
      p.invalidate();
    };
    if (ios && !a.isPresented) {
      if (popup?.tag === tag) {
        hide();
        view.emit(f, 'dismiss', {});
        sent = true;
      }
      if (children.length) {
        const child = layout(read(children[0]), width, height);
        result.parts.push({...child, hidden: true});
        p.controls.get(child.f).props.style = {display: 'none'};
      }
      return result;
    }
    if (children.length !== 1 || kind(children[0]) !== (ios ? 'GroupView' : 'ColumnView')) fail(sheet + '.children');
    const item = read(children[0]), {mods} = item;
    const properties = a.properties ?? {};
    for (const key in properties) if (!['shouldDismissOnBackPress', 'shouldDismissOnClickOutside'].includes(key)) fail(sheet + '.properties.' + key);
    const handle = ios ? mods.presentationDragIndicator?.visibility !== 'hidden' : a.showDragHandle !== false;
    // SheetBottomTokens and SheetDefaults.DragHandleVerticalPadding. SwiftUI sheet
    // geometry follows the driver's form sheet and is not measured on a device.
    const inset = !ios && handle ? 48 : 0;
    const child = layout(item, width, height - insets.top - insets.bottom - inset);
    const available = height - insets.top - insets.bottom;
    let detent = -1;
    if (ios && !a.fitToContents) {
      const detents = mods.presentationDetents?.detents ?? ['large'];
      detent = Math.min(...detents.map(d => d === 'medium' ? 0.5 : d === 'large' ? 1 : d.fraction ?? d.height / available));
      if (!(detent > 0 && detent <= 1)) fail('GroupView.presentationDetents');
    }
    const frame = result.sheet = p.sheetFrame(width, height, detent, child.height + inset + (ios ? 0 : insets.bottom));
    if (!ios && !a.skipPartiallyExpanded && !a.initialFullyExpanded && frame.tall > height / 2) {
      frame.tall = height / 2;
      frame.y = height / 2;
    }
    const style = mods.presentationBackground?.style;
    if (style && style.type !== 'color') fail('GroupView.presentationBackground.' + style.type);
    const fill = style?.color ?? a.containerColor;
    const radius = ios ? 38 : 28;
    control.draw.push({scrim: a.scrimColor == null ? ios ? 0x33000000 : 0x52000000 : textColor(a.scrimColor), raise: 1},
      {path: p.box(0, 0, width, frame.tall + (ios ? 0 : radius), radius), fill: fill == null ? ios ? 0xffffffff : 0xfff7f2fa : textColor(fill)});
    if (handle) control.draw.push({path: ios ? p.box(width / 2 - 28, 5, 59, 4.5, 2.25) : p.box(width / 2 - 16, 22, 32, 4, 2),
      fill: ios ? 0xffc4c4c7 : 0xff49454f});
    const props = p.controls.get(child.f).props;
    props.testID ??= a.testID;
    props.role = 'dialog';
    result.parts.push({...child, y: inset});
    popup = {tag, dismiss(back) {
      if (properties[back ? 'shouldDismissOnBackPress' : 'shouldDismissOnClickOutside'] === false) return;
      view.emit(f, ios ? 'isPresentedChange' : 'dismissRequest', ios ? {isPresented: false} : {});
    }};
    return result;
  }

  // The universal picker owns these slots. They are not laid out as ordinary stacks.
  function slot(f, expected) {
    if (!f || kind(f) !== 'SlotView' || (view.props(f).name ?? view.props(f).slotName) !== expected) fail(picker + '.' + expected);
    read(f);
    p.controls.set(f, {props: {}, draw: []});
    return view.children(f);
  }
  function menu({f, a, mods}, control, children, maxW) {
    const {props, draw} = control, parts = [], options = [];
    const id = f.stateNode.canonical;
    let s = selections.get(id);
    if (!s) selections.set(id, s = {open: false});
    const menu = children[1];
    if (children.length !== 2) fail(picker + '.children');
    let label, open, dismiss;
    if (ios) {
      if (!mods.menu || slot(children[0], 'label').length) fail('PickerView.label');
      if (s.prop !== a.selection) s.value = s.prop = a.selection;
      for (const child of slot(menu, 'content')) {
        const {a: item, mods: {tag: value}} = read(child, 'picker');
        if (kind(child) !== 'TextView' || value == null) fail('PickerView.tag');
        for (const m of item.modifiers) if (m.$type !== 'tag') fail('PickerView.TextView.' + m.$type);
        options.push({f: child, text: item.text, value, selected: value === s.value});
      }
      label = options.find(o => o.selected)?.text ?? '';
      open = s.open;
      control.press = () => (s.open = true);
      dismiss = () => { s.open = false; p.invalidate(); };
      props.accessibilityLabel = mods.label;
    } else {
      const anchor = read(children[0]);
      if (anchor.name !== 'TextFieldView' || !anchor.mods.menuAnchor || !anchor.a.readOnly || anchor.a.variant !== 'filled') fail(picker + '.menuAnchor');
      if (kind(menu) !== 'ExposedDropdownMenuView') fail(picker + '.menu');
      read(menu);
      const field = {props: {}, draw: []};
      p.controls.set(anchor.f, field);
      if (!s.visible && anchor.mods.onVisibilityChanged) {
        view.emit(anchor.f, 'globalEvent', {payload: ['onVisibilityChanged', {isVisible: true}]});
        s.visible = sent = true;
      }
      for (const option of view.children(menu)) {
        const item = read(option), [title, check] = view.children(option);
        if (item.name !== 'SelectableDropdownMenuItemView') fail(picker + '.' + item.name);
        for (const key in item.a.colors) if (key !== 'containerColor' || item.a.colors[key] !== 'transparent') fail(item.name + '.colors.' + key);
        const [text] = slot(title, 'text'), [icon] = slot(check, 'selectedLeadingIcon');
        if (kind(text) !== 'TextView' || kind(icon) !== 'IconView' || !/check\.xml$/.test(view.props(icon).source?.uri)) fail(item.name + '.children');
        read(icon);
        read(text);
        p.controls.set(icon, {props: {}, draw: []});
        p.controls.set(text, {props: {}, draw: []});
        options.push({f: option, text: view.props(text).text, disabled: item.a.enabled === false, selected: item.a.selected});
      }
      label = p.fieldLabels?.get(anchor.f.stateNode.canonical) ?? '';
      props.accessibilityLabel = anchor.mods.label;
      props.accessibilityState.disabled = anchor.a.enabled === false;
      open = a.expanded;
      control.press = () => view.emit(f, 'expandedChange', {value: true});
      dismiss = () => view.emit(menu, 'dismissRequest', {});
    }
    // iOS menu and label bounds are not measured on a device.
    // Android TextFieldDefaults, FilledTextFieldTokens, SegmentedMenuTokens.Item.
    const size = ios ? 17 : 16, width = Math.min(maxW, ios ? measure(label, size, 400).width + 32 : 280);
    const height = ios ? 44 : 56;
    props.role = 'combobox';
    props.accessible = true;
    props.accessibilityLabel ??= label;
    props.accessibilityValue = {text: label};
    props.accessibilityState.expanded = open;
    if (!ios) draw.push({path: p.box(0, 0, width, height), fill: 0xffe6e0e9});
    draw.push({text: label, color: ios ? 0xff007aff : 0xff1d1b20, size, rect: [ios ? 0 : 16, 0, Math.min(Math.ceil(measure(label, size, 400).width), width - 32), height]});
    if (ios) draw.push({image: 'sf:chevron.up.chevron.down:14:0', rect: [width - 20, 0, 14, height], fit: 'symbol', tint: 0xff007aff});
    const panel = {props: open ? {} : {style: {display: 'none'}}, draw: []};
    p.controls.set(menu, panel);
    const w = Math.min(maxW, Math.max(width, ...options.map(o => measure(o.text, size, 400).width + 48)));
    const h = options.length * 44;
    if (open) {
      popup = {tag: view.tag(menu), dismiss};
      panel.draw.push({scrim: 0, raise: 1}, {path: p.box(0, 0, w, h), fill: ios ? 0xffffffff : 0xfff3edf7});
    } else if (popup?.tag === view.tag(menu)) popup = null;
    const rows = options.map((o, i) => {
      const select = () => {
        if (!ios) return view.emit(o.f, 'itemPressed', {});
        dismiss();
        if (s.value !== o.value) view.emit(f, 'selectionChange', {selection: o.value});
        s.value = o.value;
        return true;
      };
      const props = {role: 'menuitem', accessibilityLabel: o.text, accessibilityState: {selected: o.selected, disabled: !!o.disabled}};
      const draw = [{text: o.text, size, color: 0xff1d1b20, rect: [32, 0, measure(o.text, size, 400).width, 44]}];
      if (o.selected) draw.push({text: '✓', size, color: 0xff1d1b20, rect: [0, 0, 32, 44]});
      p.controls.set(o.f, {props, draw, press: select});
      return {f: o.f, width: w, height: 44, y: i * 44, parts: []};
    });
    parts.push({f: menu, width: w, height: h, y: height, parts: rows, hidden: !open});
    return {f, width, height, parts};
  }
  return {
    names: [picker, sheet], modifier,
    layout: (item, ...args) => (item.name === sheet ? bottomSheet : menu)(item, ...args),
    pending() { const answer = sent; sent = false; return answer; },
  };
}
