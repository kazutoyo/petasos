<img src="docs/logo.png" alt="petasos のロゴ。翼のついた帽子" width="160">

# petasos

[English](README.md)

petasos は、React Native アプリの E2E テストを、シミュレータ、エミュレータ、実機のどれも使わずに動かすツールです。

React Native 自身の C++ コードから作った小さなコマンドラインのホストに、アプリの JavaScript バンドルを読み込みます。JavaScript エンジンの Hermes、描画を担う Fabric、レイアウトを担う Yoga は、どれも本物が動きます。タップ、入力、スクロールは React Native 自身のヒットテストとイベントを通ります。そのため、ほかの要素に覆われたボタンは、実機と同じように押せません。

目標は次の 2 つで、上にあるほうを優先します。

1. **実機と同じ振る舞い。** ここで通るテストは実機でも通り、壊れたアプリはここでも失敗すること。
2. **速さ。** 時計が仮想なので、タイマーやアニメーションを実時間で待ちません。サンプルアプリの E2E テスト 4 本は、Android エミュレータで約 25 秒、petasos では約 1 秒で終わります。

![サンプルアプリの操作](docs/flow.png)

名前は、ギリシャ神話のヘルメスがかぶる翼のついた帽子「ペタソス」から取りました。

## 現在の状態

アルファ版です。コマンドや設定は今後変わることがあります。macOS では iOS と Android のアプリ、Linux では Android のアプリを対象にしています。

- このリポジトリのサンプルアプリと、Expo Router、Reanimated、Gesture Handler、Nitro Modules を使った大きな製品アプリ 1 つの E2E テスト 5 本が動きます。
- ほかのアプリでは、手を加える必要があるかもしれません。Kotlin、Swift、Objective-C で書かれたネイティブモジュールには、JavaScript で書いた代わりの実装が要ります。よく使われる Expo とコミュニティのモジュールの分は用意してあり、自分で足すこともできます。
- 実機でのテストを置き換えるものではありません。OS が描く画面のうち、タブバーやシートは似せて描いたもので、キーボード、アラート、権限のダイアログは表示しません。

## 自分のアプリで使う

Node 22.23 以降と、macOS 14 以降の Apple シリコン搭載 Mac、または glibc 2.39 以降の Linux（Ubuntu 24.04 など）が必要です。パッケージをインストール済みの Expo または React Native アプリのディレクトリで実行します。

```bash
npm install -D e2e@0.26.1 @e2e-dev/core@0.26.1 github:kazutoyo/petasos
npx petasos init   # アプリを確認し、ビルド済みのホスト（最大で約 60 MB）を取得し、petasos/ を作ってアプリを一度開く
npx petasos run    # アプリをバンドルし、petasos/tests のテストを動かす
```

`init` は最初の画面の内容を表示し、画像も保存します。アプリが使ったネイティブモジュールのうち petasos にないものの名前も示し、ネイティブのソースから代わりの実装の下書きを作ります。中身は自分かコーディングエージェントが埋めます。埋めるまでテストは失敗します。アプリが実機と同じようには動いていないためです。

`run` は毎回アプリをバンドルするので、古いコードをテストすることはありません。M2 Max では、素の React Native アプリが両方の OS で約 4 秒でした。

Linux で正確なのは Android の設定だけです。iOS のフォントは macOS にしか付いてこないため、`init` は Linux では iOS を外します。

ホストには、Reanimated、Worklets、Gesture Handler、Nitro Modules、MMKV、Unistyles の C++ コードが、[host.json](host.json) に書いた版で入っています。自分のアプリに合うかどうかは `npx petasos doctor` で分かります。合わない場合は、このリポジトリをクローンしてアプリ用のホストをビルドします。

## petasos を開発する

```bash
npm install
scripts/setup.sh                  # ビルド済みのホストを .rn/ にダウンロードする
scripts/test.sh                   # example/App.js に example/flow.mjs を流す
scripts/test.sh --shots=/tmp/out  # 手順ごとの画面を PNG でも保存する
scripts/check.sh                  # すべてのチェックを動かす
```

`Dockerfile` もあります。

### ホストを自分でビルドする

JDK 17 以降、約 6 GB の空き容量、Android SDK の一部の部品が必要です。M2 Max で約 6 分かかりました。部品は、SDK 付属のコマンドラインツール（Android Studio の SDK Manager にある「Android SDK Command-line Tools」）で入れます。

```bash
"${ANDROID_HOME:-$HOME/Library/Android/sdk}/cmdline-tools/latest/bin/sdkmanager" 'platforms;android-37.0' 'ndk;28.2.13676358' 'cmake;3.30.5'
scripts/setup.sh --build                          # 固定した版の React Native を .rn/ に取得し、ホストをビルドする
scripts/build-native.sh <アプリのディレクトリ>    # アプリが使うパッケージの C++ コードを加える
```

Linux では `docker build --build-arg SETUP=--build -t petasos .` が最初の 2 つを行います。Android SDK は要りません。イメージは 4.2 GB です。

## テストを書く

テストは E2E フレームワーク [e2e](https://github.com/e2e-inc/e2e) で書きます。同じファイルをシミュレータや実機でも動かせます。

```ts
import { test, expect } from 'e2e'

test('ログインできる', async ({ screen }) => {
  await screen.getByTestId('email').fill('me@example.com')
  await screen.getByTestId('password').fill('hunter2')
  await screen.getByTestId('login').tap()
  await expect(screen.getByText('Cart: 0')).toBeVisible()
})
```

`init` が作る設定では、アプリの通信がコンピューターの外に出ることはありません。応答は `petasos/network.ts` に書きます。通信のほか、ほかの版のライブラリ、動画の録画、実機との比較は [engine/README.md](engine/README.md)（英語）で説明しています。

Claude Code や Codex などのコーディングエージェント向けのスキルもあります。アプリへの導入、ネイティブのソースを読んで代わりの実装を埋める作業、テストの実行、失敗の調査を任せられます。

```bash
npx skills add kazutoyo/petasos
```

## 詳しい資料

- [RFC 0001: A headless host based on Fantom](docs/rfcs/0001-headless-host.md)（英語）に、設計、比較した方式、計測結果、実機との既知の差をまとめています。
- [ロードマップ](docs/roadmap.md)（英語）に、今後の予定をまとめています。

## ライセンス

[MIT](LICENSE) です。他のプロジェクトのコードを元にした部分は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) にまとめています。
