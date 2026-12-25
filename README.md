# lightcamel

React Native アプリの E2E を、シミュレータなしで速く動かす実験。実機と同じ振る舞いになることを目標にする。

React Native のテスト用ホスト Fantom（本物の Hermes、Fabric、Yoga が動く）を土台にする。本家への PR は当面出さない。

## 使い方

```bash
scripts/setup.sh   # 固定したコミットの React Native を .rn/ に取得してビルドする
scripts/test.sh    # example/App.js に example/flow.mjs を流す
```

`LC_RN=<path>` で、ビルド済みの React Native を指定できる。

`scripts/test.sh --shots=<dir>` で、手順ごとの画面を PNG に残せる。

![検証用アプリの操作](docs/flow.png)

## 仕組み

- `src/driver.js` はアプリと同じ Hermes の中で動く。要素の中心座標を Fabric のヒットテストに通し、当たった要素へタッチを送る。覆われた要素は押せない。
- 時計は仮想で、1 フレーム 16 ms ずつ進む。タイマー、アニメーション、`Date.now()`、`performance.now()` が同じ時計を使う。
- `src/run.mjs` がホストを起動し、手順を 1 つずつ送る。
- `src/probe.mjs` は公式サンプルの画面を 1 つずつ別プロセスで描画し、動かないものを一覧にする。
- `oracle/native.py` は同じ操作を Android で行い、結果と位置を記録する。機種と端末 ID は固定の使い捨て。

## 2026-12-26 の計測（M2 Max、React Native main 487484e）

| 項目 | 結果 |
|---|---|
| 25 ステップの通し（本番バイトコード、10 回） | 中央値 424 ms、範囲 376 から 472 ms、失敗 0 |
| 最初の画面まで（同上） | 中央値 16 ms、範囲 15 から 29 ms |
| 100 回を 8 並列（ドライバ改良前） | 11.3 秒、失敗 0 |
| 公式サンプルの描画 | 627 例中 608 例がエラーなし。動作は未確認 |
| Android エミュレータ（Pixel 9、React Native 0.88.2）との比較 | 各ステップの結果は一致。位置は横がほぼ一致、縦は 4 から 8 dp ずれる |

通しの計測は `Date.now()` を仮想時計にする前のもの。

## 分かっている差

- 文字の高さが Android と違う（24 px で実機 32.4 dp、ここでは 28 dp）。縦のずれの原因と見ている。
- `zoomScale` を渡さないと、スクロールイベントの値が 0 になり、`VirtualizedList` が末尾へ飛ぶ。実機は 1 を送る。ドライバで補正済み。
- ネイティブイベントの `timeStamp` は実時間のまま。
- `fetch` と WebSocket はスタブ。
- スクロールの慣性、キーボード、`Modal` の表示、戻るボタンは未実装。
- `Appearance`、`KeyboardObserver`、`I18nManager`、`BlobModule`、`AccessibilityInfo`、`PermissionsAndroid`、`DialogManagerAndroid`、`StatusBarManager` のネイティブモジュールがない。
- アプリ独自やサードパーティのネイティブモジュールは C++ のものしか載せられない。Kotlin と Swift のものは代わりの実装が要る。
- バンドルは `platform=android` だけを試した。

## 検討した方式

| 方式 | 速さ | 実機との近さ | 判断 |
|---|---|---|---|
| Fantom を土台にした自前ホスト | 速い（計測済み） | JS、React、レイアウト、イベントは本物。OS の UI は自作 | 採用 |
| 実機、エミュレータ | 遅い | 本物 | 答え合わせに使う |
| Robolectric に ReactAndroid を載せる | 未計測 | Android の View が本物になる可能性 | 前例を見つけられず保留 |
| react-native-web と軽量ブラウザ | 未計測 | React Native のネイティブ層を通らない | 不採用 |
| OS の UI をすべて再実装 | 速い | 高くできるが実装量が膨大 | 不採用 |
