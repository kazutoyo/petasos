// iOS software keyboard for screenshots. Layout is in points, independent of capture scale.
(() => {
  const p = globalThis.__petasos, {device, box, label} = p;
  p.drawKeyboard = (props, text) => {
    const w = device.width, height = p.keyboard(), top = device.height - height;
    const dark = props.keyboardAppearance === 'dark' || (props.keyboardAppearance !== 'light' && device.colorScheme === 'dark');
    const ink = dark ? 0xffffffff : 0xff000000;
    const normal = dark ? 0xff69696d : 0xffffffff, special = dark ? 0xff46464a : 0xffaab1bc;
    const ops = [];
    const rect = (x, y, width, h, r, fill) => ops.push({path: box(x, y, width, h, r), fill});
    rect(0, top, w, height, 0, dark ? 0xff303034 : 0xffd1d5db);
    const numeric = ['number-pad', 'decimal-pad', 'numeric', 'phone-pad'].includes(props.keyboardType);
    const step = Math.min(54, (height - device.insets.bottom) / 4);
    if (step <= 12) return ops;
    const h = step - 12;
    const toolbar = Math.min(47, Math.max(0, height - device.insets.bottom - step * 4 - (device.insets.bottom ? 39 : 0)));
    const y0 = top + toolbar + 6;
    if (props.secureTextEntry && toolbar >= 36) {
      ops.push(label('Passwords', 17, ink, [20, top, w - 20, y0 - top]));
      const x = w / 2 - 45, y = top + (y0 - top) / 2;
      rect(x - 6, y - 13, 12, 12, 6, ink);
      rect(x - 2, y - 11, 4, 4, 2, normal);
      rect(x - 2, y - 2, 4, 11, 1, ink);
    }
    function key(row, x, width, title, alt = false, size = 24) {
      const y = y0 + row * step;
      width = Math.round(x + width) - Math.round(x);
      x = Math.round(x);
      rect(x + 3, y + 1, width - 6, h, 5, dark ? 0xff111111 : 0xff898b8f);
      rect(x + 3, y, width - 6, h, 5, alt ? special : normal);
      // Lowercase glyphs sit higher than the line box centre on a letter key.
      const lift = /^[a-z]$/.test(title) ? 3 : 0;
      ops.push(label(title, Math.min(size, h * .62), ink, [x, y - lift, width, h]));
    }
    if (numeric) {
      const decimal = ['numeric', 'decimal-pad'].includes(props.keyboardType);
      const keys = ['1','2','3','4','5','6','7','8','9', decimal ? '.' : props.keyboardType === 'phone-pad' ? '+*#' : '', '0','⌫'];
      keys.forEach((title, i) => { if (title) key(Math.floor(i / 3), i % 3 * w / 3, w / 3, title, i === 9 || i === 11); });
    } else {
      const cap = props.autoCapitalize ?? 'sentences';
      const upper = cap === 'characters' || (cap === 'words' && (!text || /\s$/.test(text))) ||
        (cap === 'sentences' && !props.secureTextEntry && (!text || /[.!?]\s+$/.test(text)));
      const unit = w / 10;
      ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'].forEach((letters, row) => {
        const start = (w - letters.length * unit) / 2;
        [...letters].forEach((c, i) => key(row, start + i * unit, unit, upper ? c.toUpperCase() : c));
      });
      key(2, 0, 1.2 * unit, upper ? '⬆' : '⇧', !upper);
      key(2, w - 1.2 * unit, 1.2 * unit, '⌫', true);
      key(3, 0, w / 4, '.?123', true, 16);
      const extra = props.keyboardType === 'email-address' ? ['@', '.'] : props.keyboardType === 'url' ? ['.', '/', '.com'] : [];
      key(3, w / 4, w / 2 - extra.length * unit, 'space', false, 16);
      extra.forEach((c, i) => key(3, w * .75 - (extra.length - i) * unit, unit, c, false, 14));
      key(3, w * .75, w / 4, props.returnKeyType && props.returnKeyType !== 'default' ? props.returnKeyType : 'return', true, 16);
    }
    if (device.insets.bottom) rect(w / 3, device.height - 13, w / 3, 5, 2.5, dark ? normal : 0xff48494b);
    return ops;
  };
})();
