import {AppRegistry, Text} from 'react-native';

const date = new Date(Date.UTC(2025, 11, 1, 6, 5));
const number = (value, options, locale = 'en-US') => new Intl.NumberFormat(locale, options).format(value);
const parts = list => list.map(p => `${p.type}=${p.value}`).join('|');
const error = run => { try { return run(); } catch (e) { return e.name; } };
const cases = {
  plain: () => (1234.5).toLocaleString(), whole: () => (1234567).toLocaleString(), rounded: () => number(0.12345), negative: () => number(-1234.5),
  half: () => number(2.5, {maximumFractionDigits: 0}), fixed: () => number(3, {minimumFractionDigits: 2}), padded: () => number(7, {minimumIntegerDigits: 2}),
  significant: () => number(123456, {maximumSignificantDigits: 3}), ungrouped: () => number(1234, {useGrouping: false}), signed: () => number(5, {signDisplay: 'always'}),
  percent: () => number(0.256, {style: 'percent'}), dollars: () => number(1234.5, {style: 'currency', currency: 'USD'}),
  yen: () => number(1234.5, {style: 'currency', currency: 'jpy'}, 'ja-JP'), euros: () => number(1234.5, {style: 'currency', currency: 'EUR'}, 'de-DE').replace(/\s/g, ' '),
  compact: () => number(1234, {notation: 'compact'}), compactJa: () => number(12345, {notation: 'compact'}, 'ja-JP'), unit: () => number(16, {style: 'unit', unit: 'liter'}),
  notNumber: () => number(NaN), infinite: () => number(-Infinity),
  numberParts: () => parts(new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD'}).formatToParts(-1234567.5)),
  dateParts: () => parts(new Intl.DateTimeFormat('en-US', {timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false}).formatToParts(date)),
  wrongStyle: () => number(1, {style: 'none'}), wrongCurrency: () => number(1, {style: 'currency', currency: 'dollar'}),
  noCurrency: () => number(1, {style: 'currency'}), wrongDigits: () => number(1, {minimumFractionDigits: 3, maximumFractionDigits: 1}),
  locale: () => new Intl.NumberFormat().resolvedOptions().locale, digits: () => new Intl.NumberFormat('en-US', {style: 'currency', currency: 'JPY'}).resolvedOptions().maximumFractionDigits,
  weekday: () => new Date(2025, 11, 1).toLocaleDateString('ja-JP', {weekday: 'long', month: 'long', day: 'numeric'}),
};
const seen = Object.fromEntries(Object.entries(cases).map(([name, run]) => [name, error(run)]));
AppRegistry.registerComponent('Main', () => () => <Text testID="intl">{JSON.stringify(seen)}</Text>);
