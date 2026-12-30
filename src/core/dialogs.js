// Alert.alert() and what the dialogs of the platform share. Sizes were read from an iPhone 17 simulator with iOS 27.2 and a
// Pixel 9 emulator with Android 16.
(() => {
  const p = globalThis.__petasos, {modules, device} = p, ios = globalThis.__petasosConfig.platform === 'ios';
  // What `items` and `draw` place around (0, 0), at another place.
  p.moved = ({items, draw}, x, y) => ({
    items: items.map(item => ({...item, rect: {...item.rect, x: item.rect.x + x, y: item.rect.y + y}})),
    draw: draw.map(op => ({...op, matrix: [1, 0, 0, 1, x, y]}))
  });
  // The content of a window in the middle of the screen, above a scrim.
  p.centered = (width, height, radius, fill, scrim, content) => {
    const x = (device.width - width) / 2, y = (device.height - height) / 2;
    const {items, draw} = p.moved({...content, draw: [{path: p.box(0, 0, width, height, radius), fill}, ...content.draw]}, x, y);
    return {frame: {x, y, width, height}, items, draw: [{path: p.box(0, 0, device.width, device.height), fill: scrim}, ...draw]};
  };

  // AppCompat's color for an app that sets none.
  const ACCENT = p.accent = 0xff008577;

  // The row of buttons at the bottom of an Android dialog, given in the order positive, negative, neutral. The neutral button is
  // at the left, and buttons that do not fit side by side are stacked. `right` and `y` are the corner they start from.
  p.androidButtons = (buttons, {left, right, y, min = 64, pad = 8, height = 48, color = ACCENT}) => {
    buttons = buttons.map(b => { const text = b.label.toUpperCase(); return {...b, text, width: Math.max(min, p.measure(text, 14, 500).width + 2 * pad)}; });
    const stacked = buttons.reduce((sum, b) => sum + b.width, 0) > right - left;
    let x = right;
    const items = buttons.map((b, i) => {
      const at = stacked ? right - b.width : b.id === 'button3' ? left : (x -= b.width);
      return {key: b.id, role: 'button', text: b.text, testId: 'android:id/' + b.id, rect: {x: at, y: y + (stacked ? i * height : 0), width: b.width, height}, press: b.press};
    });
    return {items: stacked ? items : items.toReversed(), height: stacked ? buttons.length * height : height,
      draw: items.map(({text, rect: r}, i) => p.label(text, 14, buttons[i].color ?? color, [r.x, r.y, r.width, r.height], {weight: 500}))};
  };

  // Lines of text from `y` down. The width of the box is what a line may take.
  function lines(key, text, size, weight, color, {x, y, width, left = true}) {
    const {lines, lineHeight} = p.lines(text, size, weight, width), height = lines.length * lineHeight;
    return {height, item: {key, role: 'text', text, rect: {x, y, width, height}},
      draw: lines.map((line, i) => p.label(line, size, color, [x, y + i * lineHeight, width, lineHeight], {weight, left}))};
  }

  if (ios) {
    modules.AlertManager = {alertWithArgs({title, message, type, buttons, cancelButtonKey, destructiveButtonKey}, done) {
      if (type && type !== 'default') p.unsupported(`AlertManager.alertWithArgs with a text field (${type})`);
      const given = (buttons?.length ? buttons : [{0: 'OK'}]).map(b => { const [key, text] = Object.entries(b)[0]; return {key, text}; });
      const cancel = given.filter(b => b.key === cancelButtonKey), others = given.filter(b => b.key !== cancelButtonKey);
      const w = {modal: true, render() {
        const inner = {x: 30, width: 260, left: !!message}, parts = [];
        let height = 22;
        for (const [key, text, weight, color, gap] of [['title', title, 600, 0xff000000, 7.6], ['message', message, 400, 0xff8c8c8e, 0]]) if (text) {
          const part = lines(key, text, key === 'title' ? 17 : 15, weight, color, {...inner, y: height});
          parts.push(part);
          height += part.height + (message ? gap : 0);
        }
        height += 20;
        const beside = given.length === 2 && given.every(b => p.measure(b.text, 17, 500).width <= 116), pressed = beside ? [...cancel, ...others] : [...others, ...cancel];
        const top = height, rects = pressed.map((b, i) => (beside ? {x: 16 + i * 148, y: top, width: 140, height: 48} : {x: 16, y: top + i * 56, width: 288, height: 48}));
        height += (beside ? 1 : pressed.length) * 56 + 8;
        const items = pressed.map(({key, text}, i) => ({key: 'button-' + key, role: 'button', name: text, rect: rects[i], press() { p.close(w); p.after(0, () => done(key)); }}));
        return p.centered(320, height, 34, 0xffededed, 0x66000000, {items: [...parts.map(part => part.item), ...items], draw: [...parts.flatMap(part => part.draw),
          ...items.flatMap(({name, rect: r}, i) => [{path: p.box(r.x, r.y, r.width, r.height, 24), fill: 0xffcbcbcb},
            p.label(name, 17, pressed[i].key === destructiveButtonKey ? 0xffff383c : 0xff000000, [r.x, r.y, r.width, r.height], {weight: 500})])]});
      }};
      p.open(w);
    }};
    return;
  }

  modules.DialogManagerAndroid = {
    getConstants: () => ({buttonClicked: 'buttonClicked', dismissed: 'dismissed', buttonPositive: -1, buttonNegative: -2, buttonNeutral: -3}),
    showAlert(options, onError, onAction) {
      if (options.items) p.unsupported('DialogManagerAndroid.showAlert with items');
      const {title, message, cancelable = true} = options;
      const end = (...answer) => { p.close(w); p.after(0, () => onAction(...answer)); };
      const buttons = [['buttonPositive', 'button1', -1], ['buttonNegative', 'button2', -2], ['buttonNeutral', 'button3', -3]]
        .filter(([key]) => options[key]).map(([key, id, which]) => ({id, label: options[key], press: () => end('buttonClicked', which)}));
      const dismiss = () => { if (cancelable) end('dismissed'); };
      const w = {modal: true, outside: dismiss, back: dismiss, render() {
        const width = device.width * 0.8704, inner = {x: 24, width: width - 48};
        const draw = [], items = [];
        let height = 18;
        const add = (key, id, ...rest) => { const part = lines(key, ...rest, {...inner, y: height}); items.push({...part.item, testId: id}); draw.push(...part.draw); return part.height; };
        if (title) height += add('title', 'android:id/alertTitle', title, 20, 500, 0xde000000);
        // The message has room for at least 48, also when there is none.
        if (title) height += 8;
        height += Math.max(48, message ? add('message', 'android:id/message', message, 16, 400, 0xde000000) : 0);
        const bar = p.androidButtons(buttons, {left: 12.2, right: width - 12.2, y: height + 4});
        height += 8 + (buttons.length ? bar.height : 0);
        items.push(...bar.items);
        draw.push(...bar.draw);
        return p.centered(width, height, 2, 0xffffffff, 0x99000000, {items, draw});
      }};
      p.open(w);
    }
  };
})();
