<img src="docs/logo.png" alt="petasos のロゴ。翼のついた帽子" width="160">

# petasos

[English](README.md)

petasos は、React Native アプリの E2E テストを、シミュレータ、エミュレータ、実機のどれも使わずに動かすツールです。

React Native 自身の C++ コードから作った小さなコマンドラインのホストに、アプリの JavaScript バンドルを読み込みます。JavaScript エンジンの Hermes、描画を担う Fabric、レイアウトを担う Yoga は、どれも本物が動きます。タップ、入力、スクロールは React Native 自身のヒットテストとイベントを通ります。そのため、ほかの要素に覆われたボタンは、実機と同じように押せません。

目標は次の 2 つで、上にあるほうを優先します。

1. **実機と同じ振る舞い。** ここで通るテストは実機でも通り、壊れたアプリはここでも失敗すること。
2. **速さ。** 時計が仮想なので、タイマーやアニメーションを実時間で待ちません。下の 25 ステップのサンプルは約 0.4 秒で終わります。

![サンプルアプリの操作](docs/flow.png)

名前は、ギリシャ神話のヘルメスがかぶる翼のついた帽子「ペタソス」から取りました。

## 現在の状態

初期の実験段階です。このリポジトリのサンプルアプリは動きます。実際のアプリの多くは、まだ動きません。Kotlin や Swift で書かれたネイティブモジュールに、代わりの実装が要るためです。今は Expo のモジュールの代わりを作っています。

今後は、E2E フレームワーク [e2e](https://github.com/e2e-inc/e2e) のエンジンとして使えるようにする予定です。下の手順の書き方は仮のものです。

実機でのテストを置き換えるものではありません。Liquid Glass のように OS が描く見た目は再現しません。

## 試す

macOS、Android SDK（platform 37、NDK 28.2、CMake 3.30.5）、Node 22.23 以降、約 6 GB の空き容量が必要です。初回のビルドは M2 Max で約 6 分かかりました。

```bash
scripts/setup.sh                  # 固定した版の React Native を .rn/ に取得し、ホストをビルドする
scripts/test.sh                   # example/App.js に example/flow.mjs を流す
scripts/test.sh --shots=/tmp/out  # 手順ごとの画面を PNG でも保存する
```

テストは手順の一覧です。

```js
export default [
  ['launch', [411.43, 923.43, 2.625]], // 幅 dp、高さ dp、ピクセル比
  ['tapOn', {id: 'email'}],
  ['inputText', 'me@example.com'],
  ['tapOn', {id: 'login'}],
  ['assertVisible', {text: 'Cart: 0'}],
];
```

## 詳しい資料

- [RFC 0001: A headless host based on Fantom](docs/rfcs/0001-headless-host.md)（英語）に、設計、比較した方式、計測結果、実機との既知の差をまとめています。
