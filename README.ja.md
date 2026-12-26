<img src="docs/logo.png" alt="petasos のロゴ。翼のついた帽子" width="160">

# petasos

[English](README.md)

**React Native アプリの動作を、シミュレータもエミュレータも実機も使わずに、数秒で確かめるツールです。** 小さなコマンドラインのプログラムが、アプリの JavaScript をそのまま実行します。E2E テストを動かすことも、アプリを開いて画面のスクリーンショットを撮ることもできます。手元のノート PC でも普通の Linux マシンでも動くので、自分で確かめるときも、CI やコーディングエージェントに任せるときも、変更した直後に動作を確認できます。

![同じ 7 本のテストを並べた録画。petasos は 2.14 秒、iOS シミュレータは 71 秒で終わる](docs/comparison.gif)

*同じアプリのテスト 7 本を M2 Max で実行。どちらもビルド済みで、petasos は `--optimize` 付きです。コードを変更してから結果が出るまでは約 5 秒です。[速さの詳細](#速さ)*

> [!WARNING]
> **petasos はまだ実験段階（アルファ版）です。** コマンドや設定は今後変わることがあり、アプリによっては、動かすために追加の作業が必要です。実機でのテストの代わりにはせず、併用してください。

## petasos の特徴

- **速い。** シミュレータや端末の起動を待つ必要がありません。アプリ内の時計も仮想のもので、タイマーやアニメーションが終わるまで実際に待つことはありません。
- **シミュレータを動かせない場所でも動く。** 小さなアプリなら、CPU 1 つ、メモリ 2 GB の普通の Ubuntu マシンで十分です。Xcode、Android SDK、GPU は必要ありません。
- **実機に近い。** 描画、レイアウト、JavaScript の実行には、ブラウザやモックではなく、React Native 自身の C++ コード（Fabric、Yoga、Hermes）を使います。ほかの要素に覆われたボタンは、実機と同じように押せません。
- **未対応の機能を隠さない。** petasos が対応していないネイティブモジュールや関数をアプリが必要とすると、テストが失敗し、その名前が表示されます。
- **同じテストを実機でも使える。** テストは [e2e](https://github.com/e2e-inc/e2e) というフレームワークで書きます。同じファイルをシミュレータや実機でも動かせます。

| 確かめたいこと | petasos | シミュレータ、エミュレータ、実機 |
|---|---|---|
| 画面の表示、画面遷移、フォーム、リスト、タップやスワイプ | できる（数秒） | できる（時間がかかる） |
| OS が表示するもの（キーボード、アラート、権限のダイアログ、タブバーやシートの正確な見た目） | できない | できる |
| Swift、Kotlin、Objective-C、Java のコード、課金、カメラ、性能 | できない | できる |

## セットアップ

必要なものは次のとおりです。

- **アプリ:** Expo または React Native のアプリ。パッケージが `node_modules` にインストールされていること。React Native 0.86 と 0.88、Expo SDK 57 と 58 で動作を確認しています。Expo のアプリなら、`ios` と `android` のディレクトリも開発ビルドも必要ありません
- **Node:** 22.23 以降、または 24.8 以降
- **マシン:** macOS 14 以降の Apple シリコン搭載 Mac、または Ubuntu 24.04 などの Linux（glibc 2.39 以降）

アプリのディレクトリで、まず petasos が使えるかどうかを確認します。この段階では、npm パッケージ以外は何もダウンロードしません。

```bash
npm install -D e2e@0.26.1 @e2e-dev/core@0.26.1 petasos@alpha
npx petasos doctor
```

使えることを確認したら、セットアップをして最初のテストを動かします。

```bash
npx petasos init     # アプリを動かすプログラム（約 60 MB）をダウンロードし、petasos/ を作り、アプリを一度開く
npx petasos run      # アプリをバンドルし、petasos/tests のテストを動かす
```

`init` はアプリの最初の画面にある要素を一覧で表示し、スクリーンショットを保存して、最初のテストを作ります。その画面に必要なネイティブモジュールのうち、petasos が対応していないものがあれば名前を表示します。その場合は[代役を用意する](#ネイティブモジュール)まで、テストが失敗します。ほかの画面で別のモジュールが必要になったときは、その画面を開くテストが失敗し、モジュールの名前が表示されます。

`run` は毎回アプリをバンドルするので、変更前の古いコードをテストしてしまうことはありません。Mac では iOS と Android の両方を、Linux では Android だけをテストします。Apple のフォントが macOS にしか入っていないためです。テストする OS とファイルは次のように指定できます。

```bash
npx petasos run --target ios petasos/tests/opens.e2e.ts
```

e2e は実行後に匿名の利用統計を送ります。`E2E_TELEMETRY_DISABLED=1` で止められます。

<details>
<summary><b><code>doctor</code> でライブラリのバージョンが合わないと表示されたら</b></summary>

アプリを動かすプログラム（ホストと呼びます）には、Reanimated、Worklets、Gesture Handler、Nitro Modules、MMKV、Unistyles の C++ コードが入っています。それぞれのバージョンは [host.json](host.json) に書いてあります。はじめの 3 つは、2026 年 12 月時点で Expo SDK 58 が推奨するバージョンです。

petasos のためだけに、アプリのライブラリのバージョンを変えないでください。代わりに、[アプリに合わせたホストをビルド](CONTRIBUTING.md#build-the-host-yourself)（英語）できます。ビルドには、6 GB の空き容量と Android SDK の一部が必要です。今後はほかのバージョンの組み合わせのホストもダウンロードできるようにする[予定](docs/roadmap.md)です。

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
  await app.screenshot('signed in') // 保存先は run の実行結果に表示される
})
```

`init` が作る設定では、アプリのリクエストが実際のサーバーに届くことはありません。代わりに返すレスポンスを `petasos/network.ts` に書きます。レスポンスを書いていないリクエストは失敗し、ログに記録されます。

```ts
export function network(request: Request) {
  const { pathname } = new URL(request.url)
  if (pathname === '/v1/login') return Response.json({ name: 'Alex' })
}
```

このレスポンスが使われるのは petasos だけです。同じテストを実機で動かすには、同じ内容を返すテスト用のサーバーが必要です。

設定の項目、アプリの特定の画面を開くリンク、動画の録画、実機との比較方法は [engine/README.md](engine/README.md)（英語）で説明しています。

## コーディングエージェントと使う

Linux マシンで作業するエージェントは、ふつう、変更したアプリの画面を見られません。petasos を使えば、アプリを動かし、テストが失敗した理由を調べ、スクリーンショットで画面を見るところまで、エージェントだけでできます。Claude Code や Codex などのエージェント向けのスキルもあります。

```bash
npx skills add kazutoyo/petasos -y
```

追加したら、「petasos をこのアプリの package.json に追加して、セットアップして」のように頼みます。変更のたびに確認させたいときは、`AGENTS.md` か `CLAUDE.md` に次の 1 行を追加します。

```md
画面や操作の流れを変更したら、完了したと報告する前に `npx petasos run` を実行し、スクリーンショットを確認すること。
```

変更によってテストが失敗すると、エージェントは次のような結果を受け取ります。

```
 FAIL  |ios| tests/opens.e2e.ts > the app opens
ASSERTION_FAILED: expect.toBeVisible failed
locator: getByText("Welcome to React Native").first()
expected: visible
observed: no node (match count 0)
 ❯ tests/opens.e2e.ts:5:3
 ❯ trace .e2e/results/opens-the-app-opens-f17c82dd6a5c5183/trace.md
```

スキルにはテストの書き方と、ネイティブのソースを読んで代役を書く手順も入っています。ネイティブコードが返す値を推測で書かないように、という指示もあります。それでも、エージェントが書いた値は自分で確認してください。値とテストの両方をエージェントが書くと、値が間違っていてもテストが通ることがあるためです。

## CI やクラウドで動かす

`petasos/`、`package.json`、ロックファイルをコミットします。あとは一般的な Linux のジョブと同じです。GitHub Actions なら次のように書きます。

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

コーディングエージェントのクラウド環境では、Ubuntu 24.04 を使います。npm と GitHub に接続できるうちに実行されるように、次のコマンドをセットアップスクリプトに書きます。

```bash
npm ci && npx petasos fetch   # ホストは ~/.cache/petasos に保存される
```

そのあとはバンドルもテストもネットワークに接続せずに実行できます。petasos の CI では、CPU 1 つ、メモリ 2 GB の普通の Ubuntu コンテナで、新規作成した React Native アプリに petasos をインストールし、オフラインでテストしています。大きなアプリではさらに多くのメモリが必要です。37 MB のバンドルをコンパイルしたときは、1.7 GB のメモリを使いました。エージェント向けのクラウド環境ではまだ試していません。

## ネイティブモジュール

petasos で動くのは JavaScript と C++ です。Swift、Objective-C、Kotlin、Java は動きません。そのため、これらの言語で書かれたネイティブモジュールには、代わりに値を返す短い JavaScript が必要です。この JavaScript を**代役**（stand-in）と呼びます。

| アプリが使うもの | 必要な作業 |
|---|---|
| Reanimated、Worklets、Gesture Handler、Nitro Modules、MMKV、Unistyles | `doctor` でバージョンに問題がなければ、作業は必要ありません。ライブラリ自身の C++ コードが動きます |
| 下の一覧にあるモジュール | たいていは必要ありません。よくある使い方に対応した代役が付属しています。ただし、すべての関数に対応しているわけではありません |
| そのほかのモジュールや自作のモジュール | アプリが使う関数の分だけ、代役を書きます |

<details>
<summary><b>代役のあるモジュール</b></summary>

- **Expo:** Application、Asset、Audio、Blur、Clipboard、Constants、Crypto、Device、Fetch、Font、Haptics、Image、Image Picker（権限のみ）、Linear Gradient、Linking、Notifications、Router（ネイティブのスタックとタブを含む）、Splash Screen、Status Bar、Store Review、Tracking Transparency、Video、Web Browser。File System はディレクトリの場所を返すだけです
- **コミュニティ:** Device Info、Edge to Edge、Keyboard Controller、Pager View、Safe Area Context、Screens、SVG
- **React Native Firebase:** App、Analytics、Auth、Crashlytics、Messaging、Remote Config

AsyncStorage、Secure Store、SQLite などの代役は、まだありません。

音声と動画は再生の動作だけを再現し、音も映像も出ません。権限の要求は、許可する人がいないため、拒否されたものとして扱います。

</details>

最初の画面に必要な代役がなければ、`init` がネイティブのソースコードをもとに下書きを作り、`petasos/stand-ins.js` に書き込みます。ほかのモジュールの下書きは `npx petasos draft . MyScanner` で表示できます。下書きには、モジュールの関数がコメントとして並んでいます。そのうちアプリが使う関数について、返す値を自分で書くか、コーディングエージェントに書かせます。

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

値を書いていない関数をアプリが呼ぶと、テストが失敗し、その関数の名前が表示されます。代役の書き方は[スキル](skills/petasos/SKILL.md#write-a-stand-in)（英語）に詳しく書いてあり、エージェントを使わない場合にも参考になります。

## どこまで信頼できるか

テストが通れば、JavaScript、レイアウト、タッチの処理が動いていることを確認できます。ただし、次のことは分かりません。

- 代役や `network.ts` に書いた値が本物と同じかどうか。間違った値を書いても、petasos では検出できません
- なくてもアプリが動くモジュールについて、実機でも同じ動作になるかどうか。petasos がそのモジュールに対応していなくても、アプリが処理を続けられれば、テストは失敗しません
- 見た目がすべて正しいかどうか。SVG の文字など、表示されていなくてもテストが失敗しないものがあります。スクリーンショットで確かめてください
- ネイティブコードが動くかどうか、リリースビルドが実機で起動するかどうか

petasos が使う React Native の C++ コードは、アプリと同じバージョンではなく、2026 年 12 月時点の main ブランチのものに固定しています。

e2e のポッドキャストアプリのテスト 7 本を petasos とシミュレータ、エミュレータで動かし、42 ある操作のたびに、画面に表示された要素の名前、文字、状態、位置を比べました。結果が一致したのは、iPhone 17 のシミュレータとの比較で 41 回、Pixel 9 のエミュレータとの比較で 40 回でした。位置の差は 12 ポイントまでなら一致とみなしています。ただし、この比較の前に、同じアプリを使って petasos を修正しています。そのため、ほかのアプリでは違いがもっと出ると考えてください。大きな製品アプリ 1 つのテスト 5 本も動きますが、こちらはまだ実機やシミュレータと比べていません。実機との既知の違いは [RFC 0001](docs/rfcs/0001-headless-host.md#known-differences-from-a-device)（英語）にまとめています。たとえば、ピンチ操作や、画面を引っ張って更新する操作はできません。

### 速さ

冒頭の録画ではこの 7 本を `--optimize` 付きで動かしています。このオプションを付けない既定の設定では 2.6 秒かかります。コードを変更してから結果が出るまでの時間は、iOS か Android の片方だけなら約 5 秒です。内訳は、バンドルが 1.4 秒、コンパイルが 1.0 秒、テストが 2.6 秒です。初回はバンドルに 5.8 秒かかります。[すべての計測結果](docs/rfcs/0001-headless-host.md#measurements)（英語）

## ほかのツールとの違い

- **Detox と Maestro** は、ネイティブコードも含めたアプリ全体を、シミュレータや実機で動かします。Detox や Maestro のテストは petasos では動きません。すぐに結果がほしいテストを e2e で書き、それ以外は今のテストを使い続ける形になります。
- **Jest と React Native Testing Library** は、ネイティブの部分をモックに置き換え、レイアウトを計算せずにコンポーネントを描画します。petasos はアプリ全体を動かし、レイアウト、スクロール、タッチも実際に処理します。

## 詳しい資料

- [RFC 0001](docs/rfcs/0001-headless-host.md)（英語）: 設計、比較した方式、計測結果、実機との既知の違い
- [ロードマップ](docs/roadmap.md)（英語）: 今後の予定
- [CONTRIBUTING.md](CONTRIBUTING.md)（英語）: petasos の開発と、ホストのビルド
- [Issues](https://github.com/kazutoyo/petasos/issues): アプリが動かないときは教えてください。その際、アプリの非公開の情報は書かないでください

名前は、ギリシャ神話のヘルメスがかぶる翼のついた帽子「ペタソス」から取りました。

## ライセンス

[MIT](LICENSE) です。他のプロジェクトのコードを元にした部分は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) にまとめています。録画に映っているのは、e2e の[ポッドキャストのデモアプリ](https://github.com/e2e-inc/e2e-react-native)（MIT）です。
