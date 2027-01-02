// Exercise Fabric without depending on an Expo project or a new prebuilt bundle.
// Pass a packed Explore screen as the second argument to exercise the SDK wrappers too.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {requireHost, testerIn} from '../src/host.mts';

function fixture() {
  globalThis.petasosVector = () => '<vector android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24"><path android:fillColor="#000000" android:pathData="M0 0L24 0L12 24Z"/></vector>';
  globalThis.RN$stopSurface = () => {};
  const ios = __petasosConfig.platform === 'ios', m = nativeFabricUIManager;
  globalThis.RN$AppRegistry = {getAppKeys: () => ['main'], runApplication(_, {rootTag}) {
    let tag = 0;
    function node(name, props, ...children) {
      const type = name === 'RCTView' ? name : 'ViewManagerAdapter_ExpoUI_' + name;
      const canonical = {currentProps: props, nativeTag: tag += 2};
      const f = {type, tag: 5, stateNode: {canonical}, child: children[0]};
      const n = f.stateNode.node = m.createNode(tag, type, rootTag, {collapsable: false, ...props.style}, f);
      children.forEach((child, i) => {
        child.return = f;
        child.sibling = children[i + 1];
        m.appendChild(n, child.stateNode.node);
      });
      return f;
    }
    const text = t => node('TextView', {text: t});
    const toggle = id => node(ios ? 'ToggleView' : 'SwitchView', ios ? {testID: id, isOn: false} :
      {modifiers: [{$type: 'testID', testID: id}], value: false, nativeClickable: true});
    const daily = toggle('daily'), locked = toggle('locked');
    const button = ios ? node('Button', {testID: 'reset', label: 'Reset'}) : node('Button', {testID: 'reset'}, text('Reset'));
    const variant = (id, style, name, disabled = false) => ios ?
      node('Button', {testID: id, label: 'Continue', modifiers: [{$type: 'buttonStyle', style}, {$type: 'disabled', disabled}]}) :
      node(name, {testID: id, enabled: !disabled}, text('Continue'));
    const outlined = variant('outlined', 'bordered', 'OutlinedButton'), plain = variant('plain', 'plain', 'TextButton');
    const disabled = variant('disabled', 'borderedProminent', 'Button', true);
    const row = node(ios ? 'HStackView' : 'RowView', {}, text('Summary'), node('SpacerView', ios ? {} : {modifiers: [{$type: 'weight', weight: 1}]}), daily);
    const phrase = 'Several words to wrap '.repeat(12);
    const wrapped = node('TextView', {testID: 'wrapped', text: phrase, ...(ios ? {modifiers: [
      {$type: 'font', size: 20, weight: 'semibold'}, {$type: 'lineLimit', limit: 2},
      {$type: 'foregroundStyle', style: {type: 'color', color: '#336699'}},
      {$type: 'multilineTextAlignment', alignment: 'trailing'}, {$type: 'contentShape', shape: 'rectangle'}, {$type: 'onTapGesture'},
    ]} : {fontSize: 20, fontWeight: '600', maxLines: 2, textAlign: 'end', color: '#336699', modifiers: [{$type: 'clickable', indication: true}]})});
    const single = node('TextView', {testID: 'single', text: 'Several', ...(ios ? {modifiers: [{$type: 'font', size: 20, weight: 'semibold'}]} : {fontSize: 20, fontWeight: '600'})});
    const style = {type: 'color', color: '#abcdef'};
    const frame = node(ios ? 'HStackView' : 'RowView', {testID: 'frame', modifiers: [
      {$type: 'universalLayout', widthPoints: 160, heightPoints: 80},
      ...ios ? [{$type: 'padding', all: 6}, {$type: 'frame', width: 160, height: 80, alignment: 'bottomLeading'},
        {$type: 'background', style}, {$type: 'border', content: style, width: 2},
        {$type: 'clipShape', shape: 'roundedRectangle', cornerRadius: 10}, {$type: 'opacity', value: 0.5}] :
        [{$type: 'size', width: 160, height: 80}, {$type: 'clip', shape: {type: 'roundedCorner', radius: 10}},
          {$type: 'background', color: '#abcdef'}, {$type: 'paddingAll', all: 2},
          {$type: 'clip', shape: {type: 'roundedCorner', radius: 8}}, {$type: 'background', color: '#ffffff'},
          {$type: 'padding', start: 4, top: 4, end: 4, bottom: 4}, {$type: 'alpha', alpha: 0.5}],
    ]}, disabled);
    const check = (id, value, label) => ios ? node('ToggleView', {testID: id, isOn: value, label}) :
      node('CheckboxView', {value, nativeClickable: !label, modifiers: [
        ...label ? [{$type: 'defaultMinSize', minWidth: 48, minHeight: 48}] : [], {$type: 'testID', testID: id},
      ]});
    const box = check('reminders', false, 'Allow reminders'), refused = check('refused', true);
    const reminders = ios ? box : node('RowView', {verticalAlignment: 'center', horizontalArrangement: {spacedBy: 8},
      modifiers: [{$type: 'toggleable', role: 'checkbox', enabled: true, value: false}]}, box, text('Allow reminders'));
    const icon = ios ? node('ImageView', {testID: 'bell', systemName: 'bell.fill', useTapGesture: true,
      modifiers: [{$type: 'font', size: 28}]}) :
      node('BoxView', {testID: 'bell', modifiers: [{$type: 'size', width: 28, height: 28}, {$type: 'clickable', indication: true}]},
        node('IconView', {contentDescription: 'Bell', source: {uri: 'file://bell.png'}, size: 28}));
    const last = toggle('last');
    const more = ios ? node('Button', {testID: 'more', modifiers: [{$type: 'buttonStyle', style: 'plain'}]},
      node('HStackView', {spacing: 12, modifiers: [{$type: 'contentShape', shape: 'rectangle'}]},
        node('VStackView', {alignment: 'leading', spacing: 2}, text('More options'), text('Details')), node('SpacerView', {}))) :
      node('ListItemView', {testID: 'more', modifiers: [{$type: 'clickable', indication: true}]},
        node('SlotView', {slotName: 'headlineContent'}, text('More options')), node('SlotView', {slotName: 'supportingContent'}, text('Details')));
    const rows = [text('First'), more, last];
    const group = ios ? node('FormView', {modifiers: [{$type: 'frame', height: 110}]},
      node('SectionView', {title: 'Options'}, node('SlotView', {name: 'content'}, ...rows))) :
      node('LazyColumnView', {contentPadding: {top: 16, bottom: 16}, modifiers: [{$type: 'height', height: 110}]},
        ...rows.map(child => child === more ? more : node('ListItemView', {}, node('SlotView', {slotName: 'headlineContent'}, child))));
    const visibility = node('AnimatedVisibilityView', {visible: false}, text('Expanded details'));
    const disclosure = ios ? node('DisclosureGroupView', {isExpanded: false},
      node('SlotView', {name: 'label'}, text('Advanced')), text('Expanded details')) :
      node('ListItemView', {modifiers: [{$type: 'clickable', indication: true}]},
        node('SlotView', {slotName: 'headlineContent'}, text('Advanced')),
        node('SlotView', {slotName: 'trailingContent'}, node('IconView', {source: {uri: 'file://keyboard_arrow_down.xml'},
          modifiers: [{$type: 'graphicsLayer', rotationZ: {$animated: true, targetValue: 0, animationSpec: {$type: 'spring'}}}]})));
    const collapsible = ios ? disclosure : node('ColumnView', {}, disclosure, visibility);
    const scrolled = toggle('scrolled'), scrollRows = [text('Scroll down'), text('More'), text('Next'), scrolled];
    const scroll = ios ? node('ScrollViewComponent', {testID: 'scroll', axes: 'vertical', showsIndicators: false,
      modifiers: [{$type: 'frame', width: 300, height: 48}]}, node('VStackView', {alignment: 'leading',
        modifiers: [{$type: 'frame', maxWidth: Infinity, alignment: 'topLeading'}]}, ...scrollRows)) :
      node('ColumnView', {testID: 'scroll', modifiers: [{$type: 'size', width: 300, height: 48}, {$type: 'verticalScroll'}]}, ...scrollRows);
    const endItem = toggle('item17');
    const list = node(ios ? 'ListView' : 'LazyColumnView', {testID: 'list', modifiers: [ios ? {$type: 'frame', height: 110} : {$type: 'height', height: 110}]},
      toggle('item0'), text('Second'), text('Third'), text('Fourth'), text('Fifth'), endItem);
    const volume = node('SliderView', {testID: 'volume', value: 0.25, min: 0, max: 1, ...(ios ? {step: 0.25, mostRecentEventCount: 0} : {steps: 3})});
    const actions = node(ios ? 'HStackView' : 'RowView', {}, button, volume);
    const state = new expo.modules.ExpoUI.ObservableState({value: ''});
    const stateId = state.__expo_shared_object_id__;
    const input = ios ? node('TextFieldView', {testID: 'name', text: stateId, placeholder: 'Name', axis: 'horizontal'}) :
      node('BasicTextFieldView', {testID: 'name', value: stateId, singleLine: true},
        node('SlotView', {slotName: 'decorationBox'}, node('BoxView', {modifiers: [{$type: 'fillMaxWidth'}]},
          node('PlaceholderView', {}, text('Name')), node('InnerTextFieldView', {}))));
    const secure = ios ? [node('SecureFieldView', {testID: 'secret', text: stateId, placeholder: 'Password'})] : [];
    const fields = node(ios ? 'HStackView' : 'RowView', {}, icon, input);
    const choices = ['Daily', 'Weekly'].map((label, tag) => ios ? node('TextView', {text: label, modifiers: [{$type: 'tag', tag}]}) :
      node('SelectableDropdownMenuItemView', {selected: !tag}, node('SlotView', {slotName: 'text'}, text(label)),
        node('SlotView', {slotName: 'selectedLeadingIcon'}, node('IconView', {source: {uri: 'file://check.xml'}, size: 20}))));
    const menu = node('ExposedDropdownMenuView', {expanded: false}, ...ios ? [] : choices);
    const picker = ios ? node('PickerView', {testID: 'picker', selection: 0, modifiers: [{$type: 'pickerStyle', style: 'menu'}]},
      node('SlotView', {name: 'label'}), node('SlotView', {name: 'content'}, ...choices)) :
      node('ExposedDropdownMenuBoxView', {testID: 'picker', expanded: false}, node('TextFieldView',
        {readOnly: true, variant: 'filled', modifiers: [{$type: 'menuAnchor'}]}), menu);
    const line = (...children) => node(ios ? 'HStackView' : 'RowView', {}, ...children);
    const hosted = node('RCTView', {testID: 'hosted', accessibilityRole: 'button', accessibilityLabel: 'Open sheet', style: {width: 110, height: 36}});
    const rn = node('RNHostView', {matchContentsHorizontal: true, matchContentsVertical: true, expoInternalSizeFromChildren: true}, hosted);
    const extras = node(ios ? 'VStackView' : 'ColumnView', {}, line(single, rn), line(outlined, plain), frame,
      line(refused, reminders), fields, ...secure, group, collapsible, scroll, list);
    const column = node(ios ? 'VStackView' : 'ColumnView', {}, picker, row, locked, actions, wrapped, extras);
    const sheet = node(ios ? 'BottomSheetView' : 'ModalBottomSheetView',
      ios ? {isPresented: true, fitToContents: true, testID: 'sheet'} : {skipPartiallyExpanded: true},
      node(ios ? 'GroupView' : 'ColumnView', {testID: 'sheet'}, text('Sheet contents')));
    const host = node('HostView', {matchContentsVertical: true, testID: 'settings'}, column, sheet);
    let refusedDismiss = false;
    const below = node('RCTView', {testID: 'below', style: {height: 20}});
    const current = {child: host};
    host.sibling = below;
    const commit = () => __REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, {containerInfo: rootTag, current});
    const set = m.createChildSet(rootTag);
    for (const f of [host, below]) m.appendChildToSet(set, f.stateNode.node);
    m.completeRoot(rootTag, set);
    commit();
    globalThis.invalid = () => {
      const a = column.stateNode.canonical.currentProps;
      a.modifiers = [{$type: 'mystery'}];
      commit();
    };
    const value = ios ? 'isOn' : 'value';
    m.registerEventHandler((f, type, payload) => {
      if (f === sheet && (ios ? type === 'topIsPresentedChange' && !payload.isPresented : type === 'topDismissRequest')) {
        if (refusedDismiss) {
          column.sibling = null;
          below.stateNode.canonical.currentProps.accessibilityLabel = 'Dismissed';
        }
        refusedDismiss = true;
      }
      const a = daily.stateNode.canonical.currentProps;
      if (type === (ios ? 'topIsOnChange' : 'topCheckedChange') && f === daily) a[value] = payload[value];
      if (type === (ios ? 'topButtonPress' : 'topButtonPressed') && f === button) a[value] = false;
      if ((f === plain || f === outlined) && type === (ios ? 'topButtonPress' : 'topButtonPressed'))
        below.stateNode.canonical.currentProps.accessibilityLabel = f === plain ? 'Plain' : 'Outlined';
      if (f === icon && (ios ? type === 'topTap' : type === 'topGlobalEvent' && payload.payload[0] === 'clickable'))
        below.stateNode.canonical.currentProps.accessibilityLabel = 'Bell tapped';
      if (f === reminders) {
        if (ios && type === 'topIsOnChange') box.stateNode.canonical.currentProps.isOn = payload.isOn;
        if (!ios && type === 'topGlobalEvent' && payload.payload[0] === 'toggleable')
          reminders.stateNode.canonical.currentProps.modifiers[0].value = box.stateNode.canonical.currentProps.value = true;
      }
      if (f === refused && payload[value] === false) below.stateNode.canonical.currentProps.accessibilityLabel = 'Refused';
      if (f === disclosure && (ios ? type === 'topIsExpandedChange' && payload.isExpanded : type === 'topGlobalEvent' && payload.payload[0] === 'clickable'))
        below.stateNode.canonical.currentProps.accessibilityLabel = 'Expansion requested';
      if (f === input && type === (ios ? 'topFocusChange' : 'topFocusChanged'))
        below.stateNode.canonical.currentProps.accessibilityLabel = payload.value ? 'Focused' : 'Blurred';
      if (f === input && type === (ios ? 'topTextChange' : 'topValueChange') && (ios ? payload.value : payload.text) === 'reject')
        state.setValue({value: 'accepted'});
      if (f === picker && type === 'topExpandedChange') picker.stateNode.canonical.currentProps.expanded = payload.value;
      if (f === picker && type === 'topSelectionChange' && payload.selection === 1 || f === choices[1] && type === 'topItemPressed') {
        if (!ios) picker.stateNode.canonical.currentProps.expanded = false;
        below.stateNode.canonical.currentProps.accessibilityLabel = 'Picked';
      }
      if (f === hosted && type === 'topTouchEnd') below.stateNode.canonical.currentProps.accessibilityLabel = 'Hosted';
      if (f === volume && type === (ios ? 'topValueChanged' : 'topValueChange') && (!ios || payload.eventCount > 0))
        below.stateNode.canonical.currentProps.accessibilityLabel = 'Volume ' + payload.value;
      if (f === more && (ios ? type === 'topButtonPress' : type === 'topGlobalEvent' && payload.payload[0] === 'clickable'))
        below.stateNode.canonical.currentProps.accessibilityLabel = 'More tapped';
      if (f === scrolled && payload[value] === true) below.stateNode.canonical.currentProps.accessibilityLabel = 'Scrolled';
      if (f === endItem && payload[value] === true) below.stateNode.canonical.currentProps.accessibilityLabel = 'List requested';
      if (f === last && payload[value] === true) below.stateNode.canonical.currentProps.accessibilityLabel = 'Last requested';
      if (f === locked && payload[value] === true) below.stateNode.canonical.currentProps.accessibilityLabel = 'Requested';
      if (f === wrapped && type === 'topGlobalEvent' && (ios ? payload.onTapGesture : payload.payload[0] === 'clickable'))
        below.stateNode.canonical.currentProps.accessibilityLabel = 'Tapped';
      const gap = a[value] ? 10 : 0;
      Object.assign(column.stateNode.canonical.currentProps, ios ? {spacing: gap} : {verticalArrangement: {spacedBy: gap}});
      commit();
    });
  }};
}

const dir = mkdtempSync(join(tmpdir(), 'expo-ui-'));
try {
  const [, , platform, packed] = process.argv;
  for (const os of platform ? [platform] : ['ios', 'android']) {
    const bundle = packed ?? join(dir, 'app.hbc');
    if (!packed) {
      writeFileSync(join(dir, 'app.js'), '(' + fixture + ')();');
      execFileSync(process.execPath, ['src/pack.mts', os, join(dir, 'app.js'), bundle]);
    }
    const child = spawn(testerIn(requireHost()), ['--bundlePath', bundle, '--interactive', '--minLogLevel', 'error'], {stdio: ['pipe', 'pipe', 'inherit'], timeout: 15000});
    const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
    async function call(name, arg = {}, before = '') {
      const source = before + '$$petasos(' + JSON.stringify(name) + ',' + JSON.stringify(arg) + ')';
      child.stdin.write(Buffer.byteLength(source) + '\n' + source);
      for (;;) {
        const {value, done} = await lines.next();
        assert.ok(!done, 'host exited at ' + name);
        if (!value.startsWith('{')) continue;
        const reply = JSON.parse(value);
        if (reply.type !== 'lc') continue;
        assert.ok(reply.ok, reply.error + reply.stack);
        return reply.value;
      }
    }
    try {
      await call('launch', {url: 'expoapp://explore', redactSecure: true});
      const walk = n => [n, ...n.children.flatMap(walk)];
      let nodes;
      async function observe() {
        nodes = walk((await call('observe', {advance: 3000})).root);
      }
      const get = id => nodes.find(n => n.testId === id && !n.states.hidden);
      async function tap(id) {
        await call('perform', {kind: 'tap', id: get(id).id});
        await observe();
      }
      await observe();
      if (packed && get('hosted')) {
        assert.equal(get('hosted').name, 'Open sheet');
        await tap('hosted');
        assert.ok(get('sheet'));
      }
      if (!packed || get('sheet')) {
        assert.equal(get('sheet').role, 'dialog');
        assert.ok(get('sheet').rect.height > 0);
        assert.ok(nodes.some(n => n.text === 'Sheet contents'));
        assert.ok(!get('daily'));
        if (packed) {
          const y = get('sheet').rect.y;
          await tap('search');
          assert.equal(get('search').states.focused, true);
          if (os === 'ios') assert.ok(get('sheet').rect.y < y);
          await call('dismissKeyboard');
          await observe();
          await tap('close');
        } else {
          await call('tapAt', {x: 10, y: 10});
          await observe();
          assert.ok(get('sheet'));
          await call('back');
          await observe();
          assert.equal(get('below').name, 'Dismissed');
        }
        assert.ok(!get('sheet'));
      }
      if (!packed || get('hosted')) {
        assert.equal(get('hosted').role, 'button');
        assert.equal(Math.round(get('hosted').rect.width), 110);
        assert.equal(Math.round(get('hosted').rect.height), 36);
        if (!packed) {
          await tap('hosted');
          assert.equal(get('below').name, 'Hosted');
        }
      }
      const y = get('below').rect.y, r = get('settings').rect;
      assert.ok(r.height > 0 && Math.abs(r.y + r.height - y) < 1);
      assert.equal(get('reset').role, 'button');
      assert.equal(get('reset').name, 'Reset');
      assert.equal(get('daily').role, 'switch');
      assert.equal(get('daily').states.checked, false);
      assert.ok(nodes.some(n => n.role === 'text' && n.text && n.rect.width > 0));
      if (!packed) {
        assert.equal(Math.round(get('daily').rect.width), os === 'ios' ? 69 : 52);
        assert.equal(Math.round(get('daily').rect.height), os === 'ios' ? 28 : 48);
        assert.equal(Math.round(get('reset').rect.height), os === 'ios' ? 34 : 48);
        const image = nodes.find(n => n.role === 'image');
        assert.equal(Math.round(image.rect.width), 28);
        assert.equal(Math.round(image.rect.height), 28);
        if (os === 'android') assert.equal(image.name, 'Bell');
        await tap('bell');
        assert.equal(get('below').name, 'Bell tapped');
        assert.equal(get('reminders').role, os === 'ios' ? 'switch' : 'checkbox');
        assert.equal(get('reminders').name, 'Allow reminders');
        assert.equal(get('reminders').states.checked, false);
        assert.equal(Math.round(get('refused').rect.width), os === 'ios' ? 69 : 48);
        assert.equal(Math.round(get('reminders').rect.height), os === 'ios' ? 28 : 48);
        await tap('reminders');
        assert.equal(get('reminders').states.checked, true);
        await tap('refused');
        assert.equal(get('below').name, 'Refused');
        assert.equal(get('refused').states.checked, true);
        const frame = get('frame').rect, child = get('disabled').rect;
        assert.equal(Math.round(frame.width), 160);
        assert.equal(Math.round(frame.height), 80);
        assert.equal(Math.round(child.x - frame.x), 6);
        assert.equal(Math.round(child.y - frame.y), os === 'ios' ? 40 : 6);
        assert.equal(get('disabled').states.disabled, true);
        for (const id of ['outlined', 'plain']) {
          assert.equal(get(id).role, 'button');
          assert.equal(get(id).name, 'Continue');
          await tap(id);
          assert.equal(get('below').name, id === 'plain' ? 'Plain' : 'Outlined');
        }
        assert.equal(Math.round(get('outlined').rect.width - get('plain').rect.width), os === 'ios' ? 24 : 24);
        assert.equal(get('wrapped').role, 'text');
        assert.equal(get('wrapped').text, 'Several words to wrap '.repeat(12));
        assert.ok(get('wrapped').rect.width <= r.width);
        assert.ok(Math.abs(get('wrapped').rect.height - 2 * get('single').rect.height) < 1);
        await tap('wrapped');
        assert.equal(get('below').name, 'Tapped');
      } else if (get('wrapped')) {
        await tap('wrapped');
        assert.equal(get('below').text, 'Requests to change locked setting: 1');
        await tap('reset');
      }
      const picker = () => nodes.find(n => n.role === 'combobox');
      if (!packed || picker()) {
        assert.equal(Math.round(picker().rect.height), os === 'ios' ? 34 : 56);
        if (packed) assert.equal(picker().value, 'Daily');
        await call('perform', {kind: 'tap', id: picker().id});
        await observe();
        const weekly = nodes.find(n => n.role === 'menuitem' && n.name === 'Weekly');
        assert.ok(weekly);
        assert.ok(weekly.rect.x >= 0 && weekly.rect.x + weekly.rect.width <= r.width, 'the menu is on the screen');
        await call('perform', {kind: 'tap', id: weekly.id});
        await observe();
        assert.equal(packed ? get('below').text : get('below').name, packed ? 'Requests to change locked setting: 1' : 'Picked');
        if (packed || os === 'ios') assert.equal(picker().value, os === 'ios' ? 'Weekly' : 'Daily');
        await tap('reset');
      }
      if (!packed || get('name')) {
        const field = get('name');
        assert.equal(field.role, 'textbox');
        assert.equal(field.placeholder, 'Name');
        assert.ok(field.rect.width > 0 && field.rect.height > 0);
        await tap('name');
        assert.equal(get('name').states.focused, true);
        if (!packed) assert.equal(nodes.find(n => n.testId === 'below').name, 'Focused');
        for (const text of ['accepted', 'reject']) {
          await call('fill', {id: field.id, text});
          await observe();
          assert.equal(get('name').value, 'accepted');
        }
        await call('perform', {id: field.id, kind: 'blur'});
        await observe();
        assert.equal(get('name').states.focused, false);
        if (!packed) assert.equal(get('below').name, 'Blurred');
      }
      if (!packed && os === 'ios') {
        await tap('secret');
        const id = get('secret').id;
        await call('screenshot', join(dir, 'secret.png'));
        await call('advance', {ms: 16}, `
          if (!__petasosDrawing[${JSON.stringify(id)}]?.some(op => op.fill === 0xff000000 && op.over))
            throw Error('missing field-local redaction');
          if (!__petasosDrawing[0]?.some(op => op.text === 'Passwords'))
            throw Error('missing secure keyboard accessory');
        `);
        await call('dismissKeyboard');
        await observe();
      }
      if (!packed || get('volume')) {
        const {x, y, width, height} = get('volume').rect;
        assert.equal(get('volume').role, 'slider');
        assert.equal(Math.round(height), os === 'ios' ? 31 : 48);
        assert.equal(get('volume').value, '25%');
        await call('swipe', {from: {x: x + width / 4, y: y + height / 2}, to: {x: x + width * 0.75, y: y + height / 2}, momentum: false});
        await observe();
        assert.equal(get('volume').value, '75%');
        if (!packed) assert.equal(get('below').name, 'Volume 0.75');
        else assert.equal(get('below').text, 'Requests to change locked setting: 2');
        await tap('reset');
      }
      const header = () => nodes.find(n => n.name === 'Advanced');
      const details = () => nodes.some(n => n.text === 'Expanded details' && !n.states.hidden);
      if (!packed || header()) {
        assert.equal(header().states.expanded, false);
        assert.equal(header().role, os === 'ios' ? 'button' : 'listitem');
        assert.ok(header().rect.width > 0 && header().rect.height > 0);
        assert.equal(details(), false);
        await call('perform', {kind: 'tap', id: header().id});
        await observe();
        if (!packed) assert.equal(get('below').name, 'Expansion requested');
        assert.equal(header().states.expanded, !!packed || os === 'ios');
        assert.equal(details(), !!packed || os === 'ios');
        if (header().states.expanded) {
          await call('perform', {kind: 'tap', id: header().id});
          await observe();
          assert.equal(details(), false);
        }
      }
      if (!packed || get('scroll')) {
        const {x, y, height} = get('scroll').rect;
        assert.equal(Math.round(height), 48);
        assert.equal(get('scroll').role, 'generic');
        assert.ok(nodes.some(n => n.text === 'Scroll down'));
        assert.ok(!get('scrolled'));
        await call('swipe', {from: {x: x + 25, y: y + 45}, to: {x: x + 25, y: y - 65}, settle: true});
        await observe();
        await tap('scrolled');
        assert.equal(get('scrolled').states.checked, false);
        assert.equal(packed ? get('below').text : get('below').name, packed ? 'Requests to change locked setting: 1' : 'Scrolled');
        await tap('reset');
      }
      if (!packed || get('list')) {
        const {x, y, height} = get('list').rect;
        assert.equal(get('list').role, 'list');
        assert.equal(Math.round(height), 110);
        assert.ok(get('item0') && !get('item17'));
        if (packed) assert.equal(get('item0').name, 'Item 0');
        await call('swipe', {from: {x: x + 40, y: y + 80}, to: {x: x + 40, y: y - 950}, momentum: false});
        await observe();
        assert.ok(!get('item0'));
        await tap('item17');
        assert.equal(get('item17').states.checked, false);
        assert.equal(packed ? get('below').text : get('below').name, packed ? 'Requests to change locked setting: 1' : 'List requested');
        await tap('reset');
      }
      const group = nodes.find(n => n.role === 'list');
      if (!packed || get('first')) {
        assert.equal(Math.round(group.rect.height), 110);
        assert.ok(nodes.some(n => n.name === 'Options' || n.text === 'Options' || n.text === 'First'));
        assert.ok(!get('last'));
        const {x, y} = group.rect;
        await call('swipe', {from: {x: x + 40, y: y + 94}, to: {x: x + 40, y: y - 135}, momentum: false});
        await observe();
        assert.equal(get('more').role, os === 'ios' ? 'button' : 'listitem');
        assert.match(get('more').name, /More options.*Details/);
        await tap('more');
        assert.equal(packed ? get('below').text : get('below').name, packed ? 'Requests to change locked setting: 1' : 'More tapped');
        if (os === 'android') assert.equal(Math.round(get('more').rect.height), 72);
        else assert.ok(get('more').rect.height > 30);
        await tap('reset');
        await call('swipe', {from: {x: x + 40, y: y + 94}, to: {x: x + 40, y: y - 135}, momentum: false});
        await observe();
        await tap('last');
        assert.equal(get('last').states.checked, false);
        assert.equal(packed ? get('below').text : get('below').name, packed ? 'Requests to change locked setting: 1' : 'Last requested');
        await tap('reset');
      }
      if (packed && get('reminders')) {
        await tap('reminders');
        assert.equal(get('reminders').states.checked, true);
        await tap('refused');
        assert.equal(get('refused').states.checked, true);
        assert.equal(get('below').text, 'Requests to change locked setting: 1');
        if (get('bell')) {
          await tap('bell');
          assert.equal(get('below').text, 'Requests to change locked setting: 2');
        }
        await tap('reset');
      }
      await tap('daily');
      assert.equal(get('daily').states.checked, true);
      assert.ok(get('below').rect.y > y);
      if (!packed) assert.ok(Math.abs(get('below').rect.y - y - 50) < 1);
      await tap('locked');
      assert.equal(get('locked').states.checked, false);
      assert.equal(packed ? get('below').text : get('below').name, packed ? 'Requests to change locked setting: 1' : 'Requested');
      await tap('reset');
      assert.equal(get('daily').states.checked, false);
      assert.equal(get('below').rect.y, y);
      if (!packed) {
        await assert.rejects(call('advance', {ms: 16}, 'invalid();'), /mystery/);
        assert.ok((await call('report')).unsupported.some(s => s.includes('mystery')));
      }
      console.log('PASS Expo UI', os);
    } finally { child.stdin.end(); }
  }
} finally { rmSync(dir, {recursive: true}); }
