// Offline iOS smoke test for a fresh Japanese Earthcolor install. Do not start a purchase.
export default [
  ['launch', {}],
  ['assertVisible', {text: '目的を選ぶ'}],
  ['assertVisible', {text: '時間を選ぶ'}],
  ['tapOn', {text: '5分'}],
  ['assertVisible', {text: '5分を買い切りで解放する、¥500'}],
  ['tapOn', {text: '3分'}],
  ['assertNotVisible', {text: '5分を買い切りで解放する、¥500'}],
  ['tapOn', {text: 'BGM音量の設定を開く、現在BGM 35%'}],
  ['assertVisible', {text: 'サウンドバランス'}],
  ['assertVisible', {text: 'BGM音量'}],
  // Default Petasos iOS viewport, 402 x 874 points.
  ['swipe', {from: {x: 160, y: 670}, to: {x: 310, y: 670}, ms: 240, momentum: false}],
  ['assertVisible', {text: '88%'}],
];
