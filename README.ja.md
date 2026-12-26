<img src="docs/logo.png" alt="petasos のロゴ。翼のついた帽子" width="160">

# petasos

[English](README.md)

**React Native の E2E テストを、シミュレータもエミュレータも実機も使わずに、数秒で動かすツールです。** アプリの本物の JavaScript を、小さなコマンドラインのプログラムの中で動かします。手元のノート PC でも普通の Linux マシンでも動くので、人も、CI も、コーディングエージェントも、変更した直後に動作を確かめられます。

![同じ 7 本のテストを並べた録画。petasos は 2.14 秒、iOS シミュレータは 71 秒で終わる](docs/comparison.gif)

*同じアプリのテスト 7 本を M2 Max で実行。どちらもビルド済みで、petasos は `--optimize` 付きです。コードを変えてから結果が出るまでは約 5 秒です。[速さの詳細](#速さ)*

> [!WARNING]
> **petasos はまだ実験段階（アルファ版）です。** コマンドや設定は今後変わることがあり、アプリによっては動かすまでに手を加える必要があります。実機でのテストの代わりにはせず、併用してください。

## petasos の特徴

- **速い。** 起動を待つ端末がありません。時計も仮想なので、タイマーやアニメーションを実時間で待ちません。
- **シミュレータを動かせない場所でも動く。** 小さなアプリなら、CPU 1 つ、メモリ 2 GB の普通の Ubuntu マシンで足ります。Xcode、Android SDK、GPU は要りません。
- **実機に近い。** 描画、レイアウト、JavaScript エンジン（Fabric、Yoga、Hermes）は、ブラウザやモックではなく、React Native 自身の C++ コードです。ほかの要素に覆われたボタンは、実機と同じように押せません。
- **足りないものを隠さない。** petasos にないネイティブモジュールや関数をアプリが必要とすると、テストは失敗し、その名前を表示します。
- **同じテストを実機でも使える。** テストは [e2e](https://github.com/e2e-inc/e2e) というフレームワークで書きます。同じファイルをシミュレータや実機でも動かせます。

| 確かめたいこと | petasos | シミュレータ、エミュレータ、実機 |
|---|---|---|
| 画面、画面遷移、フォーム、リスト、タップやスワイプ | できる（数秒） | できる（時間がかかる） |
| OS が描くもの。キーボード、アラート、権限のダイアログ、タブバーやシートの正確な見た目 | できない | できる |
| Swift、Kotlin、Objective-C、Java のコード、課金、カメラ、性能 | できない | できる |

## セットアップ

必要なものは次のとおりです。

- **アプリ:** Expo または React Native のアプリ。パッケージが `node_modules` にインストールされていること。React Native 0.86 と 0.88、Expo SDK 57 と 58 で試しています。Expo のアプリなら、`ios`、`android` ディレクトリも開発ビルドも要りません
- **Node:** 22.23 以降、または 24.8 以降
- **マシン:** macOS 14 以降の Apple シリコン搭載 Mac、または Ubuntu 24.04 などの Linux（glibc 2.39 以降）

アプリのディレクトリで、まず petasos が使えるかどうかを確認します。パッケージのほかは何もダウンロードしません。

```bash
npm install -D e2e@0.26.1 @e2e-dev/core@0.26.1 petasos@alpha
npx petasos doctor
```

使えると分かったら、準備をして最初のテストを動かします。

```bash
npx petasos init     # アプリを動かすプログラム（約 60 MB）を取得し、petasos/ を作り、アプリを一度開く
npx petasos run      # アプリをバンドルし、petasos/tests のテストを動かす
```

`init` は最初の画面の内容を表示し、画像を保存し、最初のテストを書きます。最初の画面に必要なネイティブモジュールが petasos になければ、その名前を示します。[代役を用意する](#ネイティブモジュール)まで、テストは失敗します。先の画面でさらに必要になることもあり、そのときは、その画面を開くテストが教えてくれます。

`run` は毎回アプリをバンドルするので、古いコードをテストすることはありません。Mac では iOS と Android の両方を、Linux では Android だけをテストします。Apple のフォントが macOS にしか付いてこないためです。対象は次のように選べます。

```bash
npx petasos run --target ios petasos/tests/opens.e2e.ts
```

e2e は実行後に匿名の利用統計を送ります。`E2E_TELEMETRY_DISABLED=1` で止められます。

<details>
<summary><b><code>doctor</code> がライブラリの版の違いを指摘したら</b></summary>

アプリを動かすプログラム（**ホスト**と呼びます）には、Reanimated、Worklets、Gesture Handler、Nitro Modules、MMKV、Unistyles の C++ コードが、[host.json](host.json) に書いた版で入っています。はじめの 3 つは、2026 年 12 月時点の Expo SDK 58 の推奨版です。

petasos のためだけに版を変える必要はありません。代わりに[アプリ用のホストをビルド](CONTRIBUTING.md#build-the-host-yourself)（英語）できます。6 GB の空き容量と、Android SDK の一部が必要です。ダウンロードできる版の組み合わせは、今後増やす[予定](docs/roadmap.md)です。

</details>

## テストを書く

```ts
import { test, expect } from 'e2e'

test('ログインできる', async ({ app, screen }) => {
  await app.open()
  await screen.getByTestId('email').fill('me@example.com')
  await screen.getByTestId('password').fill('hunter2')
  await screen.getByTestId('login').tap()
  await expect(screen.getByText('Cart: 0')).toBeVisible()
  await app.screenshot('signed in') // PNG の場所は run が表示する
})
```

`init` が作る設定では、アプリの通信がサーバーに届くことはありません。応答は `petasos/network.ts` に書きます。応答を書いていない通信は失敗し、ログに出ます。

```ts
export function network(request: Request) {
  const { pathname } = new URL(request.url)
  if (pathname === '/v1/login') return Response.json({ name: 'Alex' })
}
```

この応答は petasos だけで使えます。同じテストを実機で動かすには、同じ応答を返すテスト用のサーバーが必要です。

設定、アプリ内へのリンク、動画の録画、実機との比較は [engine/README.md](engine/README.md)（英語）で説明しています。

## コーディングエージェントと使う

Linux マシンで作業するエージェントは、ふつう、自分が変更したアプリの画面を見られません。petasos があれば、アプリを動かし、失敗の内容を読み、スクリーンショットを見るところまで自分でできます。Claude Code や Codex などで使えるスキルを用意しています。

```bash
npx skills add kazutoyo/petasos -y
```

あとは「petasos をこのアプリの package.json に追加して、セットアップして」のように頼みます。変更のたびに確認させたいときは、`AGENTS.md` か `CLAUDE.md` に 1 行足します。

```md
画面や操作の流れを変更したら、完了と報告する前に `npx petasos run` を実行し、スクリーンショットを確認すること。
```

変更でテストが壊れると、エージェントには次のような結果が返ります。

```
 FAIL  |ios| tests/opens.e2e.ts > the app opens
ASSERTION_FAILED: expect.toBeVisible failed
locator: getByText("Welcome to React Native").first()
expected: visible
observed: no node (match count 0)
 ❯ tests/opens.e2e.ts:5:3
 ❯ trace .e2e/results/opens-the-app-opens-f17c82dd6a5c5183/trace.md
```

スキルには、テストの書き方と、ネイティブのソースを読んで代役を書く手順も入っています。ネイティブコードの返す値を想像で書かないようにも指示しています。それでも、書かれた値は人が確認してください。値とテストの両方をエージェントが書くと、間違った値のままテストが通ることがあるためです。

## CI やクラウドで動かす

`petasos/`、`package.json`、ロックファイルをコミットします。あとは普通の Linux のジョブです。GitHub Actions なら次のように書きます。

```yaml
jobs:
  petasos:
    runs-on: ubuntu-24.04
    env:
      E2E_TELEMETRY_DISABLED: 1
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with: { node-version: 24, cache: npm }
      - run: npm ci
      - run: npx petasos run
```

コーディングエージェントのクラウド環境では、Ubuntu 24.04 を選び、npm と GitHub に接続できるセットアップの段階で次を実行します。

```bash
npm ci && npx petasos fetch   # ホストは ~/.cache/petasos に保存される
```

そのあとは、バンドルもテストもネットワークなしで動きます。petasos の CI では、新しい React Native アプリに petasos を入れ、CPU 1 つ、メモリ 2 GB の普通の Ubuntu コンテナで、オフラインのままテストしています。大きなアプリにはもっとメモリが必要で、37 MB のバンドルのコンパイルには 1.7 GB 使いました。エージェント向けのクラウドサービスでは、まだ試していません。

## ネイティブモジュール

petasos で動くのは JavaScript と C++ です。Swift、Objective-C、Kotlin、Java は動きません。これらで書かれたネイティブモジュールには、代わりに応答する短い JavaScript が要ります。これを**代役**（stand-in）と呼びます。

| アプリが使うもの | すること |
|---|---|
| Reanimated、Worklets、Gesture Handler、Nitro Modules、MMKV、Unistyles | `doctor` が版を確認して問題なければ、何も要りません。本物の C++ コードが動きます |
| 下の一覧にあるモジュール | たいていは何も要りません。よくある使い方に対応した代役が付いています。すべての関数には対応していません |
| そのほかのモジュールや自作のモジュール | アプリが使う関数の分だけ、代役を書きます |

<details>
<summary><b>代役のあるモジュール</b></summary>

- **Expo:** Application、Asset、Audio、Blur、Clipboard、Constants、Crypto、Device、Fetch、Font、Haptics、Image、Image Picker（権限のみ）、Linear Gradient、Linking、Notifications、Router（ネイティブのスタックとタブを含む）、Splash Screen、Status Bar、Store Review、Tracking Transparency、Video、Web Browser。File System はディレクトリの場所を返すだけです
- **コミュニティ:** Device Info、Edge to Edge、Keyboard Controller、Pager View、Safe Area Context、Screens、SVG
- **React Native Firebase:** App、Analytics、Auth、Crashlytics、Messaging、Remote Config

AsyncStorage、Secure Store、SQLite などの代役は、まだありません。

音声と動画の再生では、音も映像も出ません。権限の要求は、許可する人がいないため、拒否として扱います。

</details>

最初の画面に足りない代役は、`init` がネイティブのソースから `petasos/stand-ins.js` に下書きします。ほかのモジュールの下書きは `npx petasos draft . MyScanner` で表示できます。下書きでは関数がコメントで並ぶので、アプリが使う関数の返す値を、自分かコーディングエージェントが書きます。

```js
// requireNativeModule('MyScanner') で使うモジュール
__petasos.expoModule('MyScanner', {
  isAvailable: () => false, // from source: ios/MyScanner.swift:42
})

// NativeModules や TurboModuleRegistry で使うモジュール
__petasos.modules.MySettings = {
  getConstants: () => ({ theme: 'light' }), // from source: MySettings.kt:18
}
```

値を書いていない関数をアプリが呼ぶと、テストは失敗し、その名前を表示します。代役の書き方は[スキル](skills/petasos/SKILL.md#write-a-stand-in)（英語）に詳しく書いてあり、エージェントを使わない場合にも参考になります。

## どこまで信頼できるか

**テストが通ったら**、JavaScript、レイアウト、タッチの処理は動いています。ただし、次のことは分かりません。

- 代役や `network.ts` に書いた応答が、本物と同じかどうか。間違った値を書いても、petasos は気づけません
- なくてもアプリが動く任意のモジュールが、実機でも同じ結果になるかどうか。petasos にないだけでは、テストは失敗しません
- 見た目がすべて正しいか。SVG の文字など、描かれなくてもテストが失敗しないものがあります。スクリーンショットで確かめてください
- ネイティブコードが動くか、リリースビルドが実機で起動するか

petasos が使うのは、アプリと同じ版ではなく、2026 年 12 月の main ブランチに固定した React Native の C++ コードです。

e2e のポッドキャストアプリのテスト 7 本を petasos と端末の両方で動かし、42 の手順ごとに、画面にあるものの名前、文字、状態、位置を比べました。iPhone 17 のシミュレータとは 41、Pixel 9 のエミュレータとは 40 の手順で一致しました。位置は 12 ポイントまでの差を一致とみなしています。事前にこのアプリを使って petasos を直しているので、ほかのアプリでは違いがもっと出ると考えてください。大きな製品アプリ 1 つのテスト 5 本も動きますが、こちらは端末とまだ比べていません。既知の違いは [RFC 0001](docs/rfcs/0001-headless-host.md#known-differences-from-a-device)（英語）にまとめています。たとえば、ピンチと、引っ張って更新する操作はできません。

### 速さ

冒頭の録画は、この 7 本を `--optimize` 付きで動かしたものです。付けない既定の設定では 2.6 秒です。コードを変えてから結果が出るまでは、1 つの OS で約 5 秒です。内訳は、バンドルが 1.4 秒、コンパイルが 1.0 秒、テストが 2.6 秒です。初回だけは、バンドルに 5.8 秒かかります。[すべての計測結果](docs/rfcs/0001-headless-host.md#measurements)（英語）

## ほかのツールとの違い

- **Detox と Maestro** は、ネイティブコードも含めたアプリ全体を、シミュレータや実機で動かします。これらのテストは petasos では動きません。すぐに結果がほしい操作だけを e2e で書き、残りは今のテストを続ける使い方になります。
- **Jest と React Native Testing Library** は、ネイティブの部分をモックにして、レイアウトなしでコンポーネントを描画します。petasos はアプリ全体を動かし、レイアウト、スクロール、タッチも本物の処理を通します。

## 詳しい資料

- [RFC 0001](docs/rfcs/0001-headless-host.md)（英語）: 設計、比較した方式、計測結果、実機との既知の違い
- [ロードマップ](docs/roadmap.md)（英語）: 今後の予定
- [CONTRIBUTING.md](CONTRIBUTING.md)（英語）: petasos の開発と、ホストのビルド
- [Issues](https://github.com/kazutoyo/petasos/issues): アプリが動かないときは教えてください。アプリの非公開の情報は書かないでください

名前は、ギリシャ神話のヘルメスがかぶる翼のついた帽子「ペタソス」から取りました。

## ライセンス

[MIT](LICENSE) です。他のプロジェクトのコードを元にした部分は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) にまとめています。録画に映っているのは、e2e の[ポッドキャストのデモアプリ](https://github.com/e2e-inc/e2e-react-native)（MIT）です。
