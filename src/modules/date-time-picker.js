// @react-native-community/datetimepicker 9: the dialogs of Android, and UIDatePicker in its compact, inline and wheels
// styles. Sizes and behavior were read from a Pixel 9 emulator with Android 16 and an iPhone 17 simulator with iOS 27.2.
(() => {
  const p = globalThis.__petasos, {modules, views, draws, view, device} = p, ios = globalThis.__petasosConfig.platform === 'ios';
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const two = n => String(n).padStart(2, '0'), clamp = (v, min, max) => Math.max(min, Math.min(max, v)), range = n => Array.from({length: n}, (_, i) => i);
  const short = name => name.slice(0, 3), hour12 = h => h % 12 || 12, half = h => (h < 12 ? 'AM' : 'PM');
  // Hermes gives all turns of a `for` loop one binding, so code that makes functions in a loop uses forEach.
  const rect = (x, y, width, height) => ({x, y, width, height});
  const daysIn = (year, month) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate(), weekday = (year, month, day) => new Date(Date.UTC(year, month, day)).getUTCDay();
  // A date is {year, month, day, hour, minute} in the time zone of the picker. A month that is out of range moves the year.
  const inMonth = (at, month, year = at.year) => {
    year += Math.floor(month / 12);
    month = (month % 12 + 12) % 12;
    return {...at, year, month, day: Math.min(at.day, daysIn(year, month))};
  };
  const day = ({year, month, day}) => year * 10000 + month * 100 + day; // orders days
  function zone({timeZoneOffsetInMinutes: offset, timeZoneName: name}) {
    // iOS compares with the default of 0, so there 0 is the time zone of the device.
    if (offset === 0 && ios) offset = null;
    if (name === 'GMT' || name === 'UTC') offset = 0;
    else if (name) p.unsupported(`DateTimePicker with timeZoneName ${name}`);
    const fields = (d, utc) => Object.fromEntries([['year', 'FullYear'], ['month', 'Month'], ['day', 'Date'], ['hour', 'Hours'], ['minute', 'Minutes']].map(([key, get]) => [key, d[`get${utc}${get}`]()]));
    if (offset == null) return {read: t => fields(new Date(t), ''), stamp: at => new Date(at.year, at.month, at.day, at.hour, at.minute).getTime(), offset: t => -new Date(t).getTimezoneOffset() || 0};
    return {read: t => fields(new Date(t + offset * 60000), 'UTC'), stamp: at => Date.UTC(at.year, at.month, at.day, at.hour, at.minute) - offset * 60000, offset: () => offset};
  }

  if (ios) installIOS(); else installAndroid();

  function installAndroid() {
    const WHITE = 0xffffffff, TEXT = 0xde000000, DIM = 0xb3ffffff, id = name => 'android:id/' + name;
    const text = (key, value, r, press, more) => ({key, role: 'text', text: value, testId: id(key), rect: r, press, ...more});
    // `done` answers what a pressed button reports.
    function buttons({dialogButtons = {}}, layout, done) {
      const all = [['positive', 'button1', 'OK'], ['negative', 'button2', 'Cancel'], ['neutral', 'button3']];
      return p.androidButtons(all.filter(([key, , label]) => label || dialogButtons[key]?.label).map(([key, id, label]) => (
        {id, label: dialogButtons[key]?.label ?? label, color: dialogButtons[key]?.textColor || undefined, press: () => done(key)})), layout);
    }
    const finish = (width, height, bar, items, draw) => p.centered(width, height + bar.height + 4.2, 4, WHITE, 0x99000000, {items: [...items, ...bar.items], draw: [...draw, ...bar.draw]});
    const line = (path, stroke, width = 2) => ({path, stroke, width});

    function calendar(s, options) {
      const {at, shown, years} = s, items = [], draw = [];
      const pick = next => { s.at = s.limit(next); s.shown = {year: s.at.year, month: s.at.month}; s.years = false; };
      items.push(text('date_picker_header_year', String(at.year), rect(16, 8, 52.6, 34.7), () => { s.years = true; s.top = null; }),
        text('date_picker_header_date', `${short(DAYS[weekday(at.year, at.month, at.day)])}, ${short(MONTHS[at.month])} ${at.day}`, rect(24, 34.7, 0, 40), () => { s.years = false; }));
      const [year, date] = items;
      date.rect.width = Math.ceil(p.measure(date.text, 34, 500).width);
      const header = [{path: p.box(0, 0, 288, 92.6), fill: p.accent}, p.label(year.text, 16, years ? WHITE : DIM, [24, 16, 0, 20], {weight: 500, left: true}),
        p.label(date.text, 34, years ? DIM : WHITE, [24, 34.7, 0, 40], {weight: 500, left: true})];
      if (years) {
        // Rows of 48 around the selected one, which is 59 high.
        const first = s.min.year, chosen = at.year - first, count = s.max.year - first + 1, topOf = i => i * 48 + (i > chosen ? 11 : 0);
        s.top = clamp(s.top ?? topOf(chosen) - 80.7, 0, Math.max(0, topOf(count) - 338.3));
        range(count).filter(i => topOf(i + 1) > s.top && topOf(i) < s.top + 338.3).forEach(i => {
          const y = topOf(i) - s.top, height = i === chosen ? 59 : 48, from = Math.max(0, y), to = Math.min(338.3, y + height), label = String(first + i);
          items.push(text('text1', label, rect(0, 92.6 + from, 288, to - from), () => pick(inMonth(s.at, s.at.month, first + i)), {key: 'year-' + label}));
          draw.push(p.label(label, i === chosen ? 26 : 16, i === chosen ? p.accent : TEXT, [0, 92.6 + y, 288, height], {weight: i === chosen ? 500 : 400}));
        });
        draw.push(...header, {path: p.box(0, 430.9, 288, 60), fill: WHITE}, line('M0 430.9H288', 0x1f000000, 1));
      } else {
        const index = shown.year * 12 + shown.month, turn = n => { s.shown = {year: Math.floor((index + n) / 12), month: (index + n) % 12}; };
        draw.push(...header, p.label(`${MONTHS[shown.month]} ${shown.year}`, 14, TEXT, [0, 116, 288, 20], {weight: 500}));
        const start = (weekday(shown.year, shown.month, 1) - (options.firstDayOfWeek ?? 0) + 7) % 7;
        for (const i of range(7)) draw.push(p.label(DAYS[(i + (options.firstDayOfWeek ?? 0)) % 7][0], 12, 0x8a000000, [20.2 + i * 35.05, 163, 35.05, 20]));
        range(daysIn(shown.year, shown.month)).forEach(i => {
          const that = {...at, ...shown, day: i + 1}, r = rect(20.2 + (start + i) % 7 * 35.05, 190.9 + Math.floor((start + i) / 7) * 40, 35.05, 40);
          const selected = day(that) === day(at), disabled = day(that) < day(s.min) || day(that) > day(s.max);
          items.push({key: 'day-' + (i + 1), role: 'generic', name: `${two(i + 1)} ${MONTHS[shown.month]} ${shown.year}`, text: String(i + 1), rect: r,
            states: {...(selected && {selected, checked: true}), ...(disabled && {disabled})}, press: () => pick(that)});
          if (selected) draw.push({path: p.box(r.x - 2.5, r.y, 40, 40, 20), fill: p.accent});
          draw.push(p.label(String(i + 1), 12, selected ? WHITE : disabled ? 0x42000000 : TEXT, [r.x, r.y, r.width, r.height]));
        });
        const arrow = (key, name, x, n, path) => { items.push({key, role: 'button', name, testId: id(key), rect: rect(x, 102.5, 48, 48), press: () => turn(n)}); draw.push(line(path, TEXT)); };
        if (index > s.min.year * 12 + s.min.month) arrow('prev', 'Previous month', 13.7, -1, 'M41 121L35 127L41 133');
        if (index < s.max.year * 12 + s.max.month) arrow('next', 'Next month', 226.3, 1, 'M247 121L253 127L247 133');
      }
      return finish(288, 435.1, buttons(options, {left: 12.2, right: 275.8, y: 435.1, min: 88}, s.done), items, draw);
    }

    function clock(s, options) {
      const {at, minutes} = s, all = options.is24Hour, items = [], draw = [{path: p.box(0, 0, 288, 100.2), fill: p.accent}, {path: p.box(32, 116.2, 224, 224, 112), fill: 0xffeeeeee}];
      items.push(text('hours', all ? two(at.hour) : String(hour12(at.hour)), rect(67.1, 8, 67.8, 80), () => { s.minutes = false; }), text('separator', ':', rect(136.8, 8, 14.5, 84.2)),
        text('minutes', two(at.minute), rect(153.2, 8, 67.8, 80), () => { s.minutes = true; }));
      draw.push(p.label(items[0].text, 60, minutes ? DIM : WHITE, [67.1 + 67.8 - Math.ceil(p.measure(items[0].text, 60).width), 10, 0, 80], {left: true}), p.label(':', 60, DIM, [136.8, 6, 14.5, 80]), p.label(items[2].text, 60, minutes ? WHITE : DIM, [153.2, 10, 0, 80], {left: true}));
      if (!all) ['AM', 'PM'].forEach((name, i) => {
        const checked = half(at.hour) === name, r = rect(229, 2.3 + i * 40, 43, 48);
        items.push({...text(name.toLowerCase() + '_label', name, r, () => { s.at.hour = s.at.hour % 12 + i * 12; }), role: 'radio', states: {checked}});
        draw.push(p.label(name, 14, checked ? WHITE : DIM, [r.x, r.y, r.width, r.height], {weight: 500}));
      });
      // The numbers are on a circle around the middle. A 24-hour clock has a second circle inside with 13 to 00.
      const put = (value, label, i, radius, selected, press) => {
        const angle = i * Math.PI / 6, x = 144 + radius * Math.sin(angle), y = 228.2 - radius * Math.cos(angle);
        items.push({key: 'number-' + value, role: 'generic', name: label, rect: rect(x - 20.2, y - 20.2, 40.4, 40.4), states: selected ? {selected} : {}, press});
        if (selected) draw.push(line(`M144 228.2L${x} ${y}`, p.accent), {path: p.box(x - 20, y - 20, 40, 40, 20), fill: p.accent});
        draw.push(p.label(minutes ? two(value) : label, radius < 80 ? 14 : 16, selected ? WHITE : radius < 80 ? 0x8a000000 : TEXT, [x - 20, y - 20, 40, 40]));
      };
      if (minutes) {
        const angle = at.minute * Math.PI / 30, on = at.minute % 5 === 0;
        if (!on) draw.push(line(`M144 228.2L${144 + 90 * Math.sin(angle)} ${228.2 - 90 * Math.cos(angle)}`, p.accent));
        range(12).forEach(i => put(i * 5, String(i * 5), i, 90, at.minute === i * 5, () => { s.at.minute = s.snap(i * 5); }));
      } else range(all ? 24 : 12).forEach(i => {
        const n = i % 12 || 12, hour = i < 12 ? n : n === 12 ? 0 : n + 12;
        const value = all ? hour : n % 12 + (at.hour < 12 ? 0 : 12);
        put(hour, i < 12 ? String(n) : two(hour), i % 12, i < 12 ? 90 : 54, at.hour === value, () => { s.at.hour = value; s.minutes = true; });
      });
      items.push({key: 'toggle_mode', role: 'button', name: 'Switch to text input mode for the time input.', testId: id('toggle_mode'), rect: rect(12.2, 344, 48.4, 48.4),
        press: () => p.unsupported('the text input mode of the Android time picker')});
      draw.push({path: p.box(26, 361, 21, 15, 2), fill: 0x8a000000});
      return finish(288, 344.4, buttons(options, {left: 99.8, right: 275.8, y: 344.4, min: 88}, s.done), items, draw);
    }

    // Three rows for each field. A tap on the row above or below selects it. A row that would change nothing is not there.
    function spinner(s, options) {
      const width = s.time ? 255.6 : 248, x0 = s.time ? 16 : 8, pitch = s.time ? 79.6 : 80, items = [], draw = [], {at} = s;
      const later = n => { const total = at.hour * 60 + at.minute + n; return {...at, hour: Math.floor(total / 60 + 24) % 24, minute: (total + 1440) % 60}; };
      const moved = n => { const d = new Date(Date.UTC(at.year, at.month, at.day + n)); return {...at, year: d.getUTCFullYear(), month: d.getUTCMonth(), day: d.getUTCDate()}; };
      const columns = s.time ? [[at => (options.is24Hour ? two(at.hour) : String(hour12(at.hour))), n => later(n * 60)], [at => two(at.minute), n => later(n * s.interval)],
        ...(options.is24Hour ? [] : [[at => half(at.hour), n => ((n > 0) === (at.hour < 12) ? later(n * 720) : at)]])] :
        [[at => short(MONTHS[at.month]), n => inMonth(at, at.month + n)], [at => two(at.day), moved], [at => String(at.year), n => inMonth(at, at.month, at.year + n)]];
      columns.forEach(([label, step], i) => {
        const x = x0 + i * pitch, now = label(at);
        [[-1, 16, 65.9], [0, 81.9, 48], [1, 129.9, 66.3]].forEach(([n, y, height]) => {
          const next = n ? s.limit(step(n)) : at, value = label(next);
          if (n && value === now) return;
          items.push({key: `${i}/${n}`, role: n ? 'button' : 'textbox', ...(n ? {text: value} : {value, testId: id('numberpicker_input')}), rect: rect(x, y, 64, height), ...(n && {press: () => { s.at = next; }})});
          draw.push(p.label(value, 14, n ? 0x61000000 : TEXT, [x, n < 0 ? 36 : n ? 157 : y, 64, n ? 20 : height]));
        });
        for (const y of [81, 131]) draw.push(line(`M${x} ${y}H${x + 64}`, 0x8a000000));
      });
      if (s.time) { items.push(text('divider', ':', rect(86.1, 96.4, 3.4, 19.4))); draw.push(p.label(':', 14, TEXT, [82, 96.4, 11.6, 19.4])); }
      return finish(width, 216.4, buttons(options, {left: 12.2, right: width - 12.2, y: 216.4, pad: 16, height: 54.1, color: TEXT}, s.done), items, draw);
    }

    function dialog(time) {
      let open = null;
      return {
        open(options) {
          const {read, stamp, offset} = zone(options), at = read(options.value);
          // The library updates an open dialog and never answers this call.
          if (open) { Object.assign(open, {at: open.limit(at), shown: at}); return new Promise(() => {}); }
          const interval = options.minuteInterval >= 1 && options.minuteInterval <= 30 && 60 % options.minuteInterval === 0 ? options.minuteInterval : 1;
          const min = options.minimumDate == null ? {year: 1900, month: 0, day: 1} : read(options.minimumDate), max = options.maximumDate == null ? {year: 2100, month: 11, day: 31} : read(options.maximumDate);
          const {promise, resolve} = Promise.withResolvers();
          const s = open = {time, interval, min, max, minutes: false,
            limit: at => (time ? at : day(at) < day(min) ? {...at, year: min.year, month: min.month, day: min.day} : day(at) > day(max) ? {...at, year: max.year, month: max.month, day: max.day} : at),
            snap: minute => Math.min(60 - interval, Math.round(minute / interval) * interval),
            end(answer) { p.close(w); open = null; p.after(0, () => resolve(answer)); },
            done(key) {
              if (key === 'neutral') return s.end({action: 'neutralButtonAction'});
              if (key === 'negative') return s.end({action: 'dismissedAction'});
              const timestamp = stamp(s.at);
              s.end({action: time ? 'timeSetAction' : 'dateSetAction', timestamp, utcOffset: offset(timestamp)});
            }};
          s.at = s.limit(at);
          if (time) s.at.minute = s.snap(at.minute);
          s.shown = {year: s.at.year, month: s.at.month};
          const wheels = options.display === 'spinner', dismiss = () => s.end({action: 'dismissedAction'});
          s.years = !time && !wheels && options.startOnYearSelection === true;
          const w = {modal: true, outside: dismiss, back: dismiss, render: () => (wheels ? spinner : time ? clock : calendar)(s, options), scroll(by) { if (s.years) s.top += by; }};
          p.open(w);
          return promise;
        },
        dismiss() {
          const was = !!open;
          if (was) open.end({action: 'dismissedAction'});
          return Promise.resolve(was);
        }
      };
    }
    modules.RNCDatePicker = dialog(false);
    modules.RNCTimePicker = dialog(true);
    ['RNCMaterialDatePicker', 'RNCMaterialTimePicker'].forEach(name => {
      modules[name] = {open: () => p.unsupported(`DateTimePicker with design="material" (${name})`), dismiss: () => Promise.resolve(false)};
    });
  }

  function installIOS() {
    const BLUE = 0xff0088ff, BLACK = 0xff000000, GRAY = 0xffeeeeef, FADED = 0x4d3c3c43;
    const states = new WeakMap();
    const sizes = {date: [135.333, 34.333], time: [97, 36.333], datetime: [226.333, 36.333], inline: [330, 324], spinner: [330, 216]};
    // The picker keeps what the user picked until the app sends another date.
    function read(f) {
      const props = view.props(f), {date, mode = 'date', displayIOS = 'default', minimumDate, maximumDate, minuteInterval, locale} = props, key = f.stateNode.canonical;
      const style = displayIOS === 'inline' || displayIOS === 'spinner' ? displayIOS : 'compact';
      if (!['date', 'time', 'datetime'].includes(mode) || style === 'inline' && mode !== 'date' || style === 'spinner' && mode === 'datetime') p.unsupported(`DateTimePicker with mode="${mode}" display="${displayIOS}"`);
      if (locale && !/^en([-_]US)?$/.test(locale)) p.unsupported(`DateTimePicker with locale="${locale}"`);
      let s = states.get(key);
      if (!s) states.set(key, s = {});
      const {read, stamp} = zone(props), min = minimumDate || -Infinity, max = maximumDate || Infinity;
      if (s.given !== date) { s.given = s.time = date; s.shown = null; }
      s.time = min > max ? s.time : clamp(s.time, min, max);
      s.at = read(s.time);
      s.shown ??= {year: s.at.year, month: s.at.month};
      const tag = view.tag(f);
      Object.assign(s, {mode, style, interval: Math.max(1, minuteInterval || 1), disabled: props.enabled === false, min: Number.isFinite(min) ? read(min) : null, max: Number.isFinite(max) ? read(max) : null,
        set(at) {
          const next = clamp(stamp(at) + (mode === 'time' ? 0 : s.time % 60000), min, max), f = view.find(tag);
          s.shown = null;
          if (next !== s.time && f) { s.time = next; view.emit(f, 'change', {timestamp: next}); }
          s.at = read(s.time);
          s.shown = {year: s.at.year, month: s.at.month};
          p.invalidate();
        }});
      return s;
    }

    const symbol = (name, tint, r) => ({image: `sf:${name}:17:0.3`, fit: 'symbol', tint, rect: r});
    // `width` is that of the header, `cells` the first column and the width of all seven.
    function calendar(s, width, cells, tint) {
      const {shown, at} = s, items = [], draw = [], title = `${MONTHS[shown.month]} ${shown.year}`, label = Math.ceil(p.measure(title, 17, 600).width);
      const index = shown.year * 12 + shown.month, toggle = () => { s.years = !s.years; };
      const button = (key, name, x, w, more) => ({key, role: 'button', name, rect: rect(x, 15.7, w, 37.6), ...more});
      items.push(button('month', 'Month', 0, width, {value: title, press: toggle}),
        button('show', s.years ? 'Hide year picker' : 'Show year picker', 8, label + 22, {value: title, testId: s.years ? 'DatePicker.Hide' : 'DatePicker.Show', press: toggle}));
      draw.push(p.label(title, 17, s.years ? BLUE : BLACK, [12, 20, 0, 30], {weight: 600, left: true}), symbol(s.years ? 'chevron.down' : 'chevron.right', BLUE, [label + 14, 20, 20, 30]));
      [['previous', 'Previous Month', width - 80.7, -1, 'chevron.left'], ['next', 'Next Month', width - 37.2, 1, 'chevron.right']].forEach(([key, name, x, n, image]) => {
        const limit = n < 0 ? s.min : s.max, disabled = !!limit && (index + n - limit.year * 12 - limit.month) * n > 0;
        items.push(button(key, name, x, 43.4, {testId: 'DatePicker.' + name.replace(' ', ''), states: disabled ? {disabled} : {}, press: () => { s.shown = {year: Math.floor((index + n) / 12), month: (index + n) % 12}; }}));
        if (!s.years) draw.push(symbol(image, disabled ? FADED : tint, [x + 8, 20, 27, 30]));
      });
      if (s.years) {
        const wheel = wheels(s, [['month', 46, 133, 'left'], ['year', 184, 75, 'left']], 184.4, width - 16, 8);
        return {items: [...items, ...wheel.items], draw: [...draw, ...wheel.draw]};
      }
      const start = weekday(shown.year, shown.month, 1), count = daysIn(shown.year, shown.month), w = cells.width / 7, h = 228 / Math.max(5, Math.ceil((start + count) / 7));
      const now = zone({}).read(Date.now());
      for (const i of range(7)) draw.push(p.label(short(DAYS[i]).toUpperCase(), 13, 0x993c3c43, [cells.x + i * w, 66, w, 20], {weight: 600}));
      range(count).forEach(i => {
        const that = {...at, ...shown, day: i + 1}, column = (start + i) % 7, r = rect(cells.x + column * w, 86.5 + Math.floor((start + i) / 7) * h, w, h);
        const selected = day(that) === day(at), today = day(that) === day(now), disabled = !!(s.min && day(that) < day(s.min) || s.max && day(that) > day(s.max));
        items.push({key: 'day-' + (i + 1), role: 'button', name: `${today ? 'Today, ' : ''}${DAYS[column]}, ${MONTHS[shown.month]} ${i + 1}`, rect: r,
          states: {...(selected && {selected}), ...(disabled && {disabled})}, press: () => s.set(that)});
        const size = Math.min(42, h), color = selected ? 0xffffffff : disabled ? FADED : today ? BLUE : BLACK;
        if (selected) draw.push({path: p.box(r.x + (w - size) / 2, r.y + (h - size) / 2, size, size, size / 2), fill: today ? BLUE : BLACK});
        draw.push(p.label(String(i + 1), 20, color, [r.x, r.y, w, h], {weight: selected ? 500 : 400}));
      });
      return {items, draw};
    }

    // Each wheel shows its rows on a drum. A tap on a row selects it. ponytail: at once, without the turn of the wheel.
    const ROWS = [[0, 23], [32, 21], [58.6, 18], [77.5, 12]];
    function wheels(s, columns, center, width, left) {
      const {at} = s, turn = (v, n, size) => ((v + n) % size + size) % size;
      const kinds = {
        month: [at => MONTHS[at.month], at => MONTHS[at.month], n => inMonth(at, turn(at.month, n, 12))],
        day: [at => String(at.day), at => String(at.day), n => ({...at, day: Math.min(turn(at.day - 1, n, 31) + 1, daysIn(at.year, at.month))})],
        year: [at => String(at.year), at => String(at.year), n => inMonth(at, at.month, at.year + n)],
        hour: [at => String(hour12(at.hour)), at => `${hour12(at.hour)} o’clock`, n => ({...at, hour: turn(at.hour, n, 24)})],
        minute: [at => two(at.minute), at => `${two(at.minute)} minutes`, n => ({...at, minute: turn(Math.floor(at.minute / s.interval), n, 60 / s.interval) * s.interval})],
        half: [at => half(at.hour), at => half(at.hour), n => ((n > 0) === (at.hour < 12) ? {...at, hour: turn(at.hour, 12, 24)} : at)]
      };
      const items = [], draw = [{path: p.box(left, center - 17, width, 34, 17), fill: GRAY}];
      columns.forEach(([kind, x, w]) => {
        const [text, value, step] = kinds[kind];
        items.push({key: kind, role: 'generic', value: value(at), rect: rect(x, center - 145.5, w, 291), swipeable: true, states: s.disabled ? {disabled: true} : {}, press(point) {
          if (!point) return;
          const dy = point.y - this.rect.y - 145.5, n = [16, 45, 68].filter(edge => Math.abs(dy) > edge).length;
          if (!n) return;
          // The end of AM and PM is one row away. The other wheels go round.
          s.set(step(Math.sign(dy) * (kind === 'half' ? 1 : n)));
        }});
        ROWS.forEach(([offset, size], n) => {
          for (const sign of n ? [-1, 1] : [1]) {
            if (kind !== 'half' || !n || n === 1 && (sign > 0) === (at.hour < 12)) draw.push(p.label(text(n ? step(sign * n) : at), size, n ? [0, 0x663c3c43, 0x4d3c3c43, 0x333c3c43][n] : BLACK, [x, center + sign * offset - 14, w, 28]));
          }
        });
      });
      return {items, draw};
    }

    const dateText = ({year, month, day}) => `${short(MONTHS[month])} ${day}, ${year}`, timeText = ({hour, minute}) => `${hour12(hour)}:${two(minute)} ${half(hour)}`;
    const TIME = [['hour', 74.9, 55], ['minute', 135.2, 49.8], ['half', 189.8, 65]];
    function content(f) {
      const s = read(f), {at, mode, style} = s, tag = view.tag(f);
      if (style === 'inline') return calendar(s, 330, {x: 0, width: 330}, BLUE);
      if (style === 'spinner') return wheels(s, mode === 'date' ? [['month', 31.9, 133], ['day', 170.1, 49], ['year', 224, 75.2]] : TIME, 108, 312, 9);
      const [width, height] = sizes[mode], states = s.disabled ? {disabled: true} : {}, items = [], draw = [];
      const whole = {key: 'picker', role: 'button', name: {date: 'Date Picker', time: 'Time Picker', datetime: 'Date and Time Picker'}[mode], rect: rect(0, 0, width, height), states};
      if (mode === 'datetime') items.push({...whole, value: `${timeText(at)}, ${dateText(at)}`});
      const pill = (key, value, x, w) => {
        const press = () => show(tag, key, rect(x, 0, w, height));
        items.push(mode === 'datetime' ? {key, role: 'button', name: value, rect: rect(x, 0, w, height), states, press} : {...whole, value, press});
        draw.push({path: p.box(x, 0, w, height, height / 2), fill: GRAY}, p.label(value, 17, s.disabled ? FADED : s.open === key ? BLUE : BLACK, [x, 0, w, height]));
      };
      if (mode !== 'time') pill('date', dateText(at), 10, 125.333);
      if (mode !== 'date') pill('time', timeText(at), mode === 'time' ? 10 : 139.333, 87);
      return {items, draw};
    }

    function show(tag, key, anchor) {
      const s = read(view.find(tag));
      s.open = key;
      s.years = false;
      const [width, height] = key === 'date' ? [320, 333] : [232, 204];
      const dismiss = () => { p.close(w); s.open = null; view.emit(view.find(tag), 'pickerDismiss', {}); p.invalidate(); };
      const w = {owner: tag, outside: dismiss, back: dismiss, render() {
        const f = view.find(tag), s = read(f), r = view.rect(f), x = clamp(r.x + anchor.x + anchor.width / 2 - width / 2, 16, device.width - 16 - width);
        // Above the button when there is no room below. That was not measured.
        const below = r.y + anchor.height + 9, y = below + height > device.height - device.insets.bottom ? r.y - 9 - height : below;
        const {items, draw} = p.moved(key === 'date' ? calendar(s, 304, {x: 2.5, width: 298.4}, BLACK) : wheels(s, [['hour', 17.8, 55], ['minute', 78.1, 49.8], ['half', 133.2, 65]], 102, 200, 8), x + 8, y);
        return {frame: rect(x, y, width, height), items: [{key: 'dismiss', role: 'button', name: 'dismiss popup', testId: 'PopoverDismissRegion', rect: rect(0, 0, device.width, device.height), press: point => { if (!point) dismiss(); }}, ...items],
          draw: [{path: p.box(x, y, width, height, 34), fill: 0xfffafafa, stroke: 0x1f000000, width: 0.5}, ...draw]};
      }};
      p.open(w);
    }

    const sized = new WeakMap();
    views.RNDateTimePicker = f => {
      const {items} = content(f), {mode, style} = read(f), tag = view.tag(f), [width, height] = sizes[style === 'compact' ? mode : style];
      items.forEach(item => {
        const node = p.node(item), {x, y, width, height} = item.rect;
        // The view may have been scrolled since.
        Object.defineProperty(node, 'rect', {enumerable: true, get() { const r = view.rect(view.find(tag) ?? f); return rect(r.x + x, r.y + y, width, height); }});
        node.id = `picker-${tag}-${item.key}`;
        p.headerItems.set(node.id, {config: f, screen: f, node, swipeable: item.swipeable, press: item.press && (point => item.press.call({rect: node.rect}, point))});
      });
      if (sized.get(f.stateNode.canonical) === width + mode) return false;
      sized.set(f.stateNode.canonical, width + mode);
      globalThis.nativeFabricUIManager.setNativeProps(f.stateNode.node, {width, height});
      return true;
    };
    draws.RNDateTimePicker = f => content(f).draw;
  }
})();
