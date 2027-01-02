<img src="https://raw.githubusercontent.com/kazutoyo/petasos/main/docs/logo.png" alt="petasos のロゴ。翼のついた帽子" width="160">

# petasos

[![npm version](https://img.shields.io/npm/v/petasos)](https://www.npmjs.com/package/petasos)
[![CI](https://github.com/kazutoyo/petasos/actions/workflows/host.yml/badge.svg)](https://github.com/kazutoyo/petasos/actions/workflows/host.yml)
[![Node.js](https://img.shields.io/node/v/petasos)](https://www.npmjs.com/package/petasos)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[ドキュメント](https://kazutoyo.github.io/petasos/ja/) · [English](README.md) · [Docs (EN)](https://kazutoyo.github.io/petasos/) · [Changelog](CHANGELOG.md) · [Releases](https://github.com/kazutoyo/petasos/releases)

**React Native アプリの動作を、シミュレータもエミュレータも実機も使わずに、数秒で確かめるツールです。** 小さなコマンドラインのプログラムが、アプリの JavaScript をそのまま実行します。アプリを開き、画面の内容をテキストとスクリーンショットで表示します。E2E テストの実行にも使えます。手元のノート PC でも普通の Linux マシンでも動くので、自分で確かめるときも、CI やコーディングエージェントに任せるときも、変更した直後に動作を確認できます。

![同じ 7 本のテストを並べた録画。petasos は 2.14 秒、iOS シミュレータは 71 秒で終わる](https://raw.githubusercontent.com/kazutoyo/petasos/main/docs/comparison.gif)

*同じアプリのテスト 7 本を M2 Max で実行。どちらもビルド済みで、petasos は `--optimize` 付きです。コードを変更してから結果が出るまでは約 5 秒です。[速さの詳細](#速さ)*

> [!WARNING]
> **petasos はまだ実験段階（アルファ版）です。** コマンドや設定は今後変わることがあり、アプリによっては、動かすために追加の作業が必要です。実機でのテストの代わりにはせず、併用してください。

## petasos の特徴

- **速い。** シミュレータや端末の起動を待つ必要がありません。アプリ内の時計も仮想のもので、タイマーやアニメーションが終わるまで実際に待つことはありません。
- **シミュレータを動かせない場所でも動く。** 小さなアプリなら、CPU 1 つ、メモリ 2 GB の普通の Ubuntu マシンで十分です。Xcode、Android SDK、GPU は必要ありません。
- **実機に近い。** 描画、レイアウト、JavaScript の実行には、ブラウザやモックではなく、React Native 自身の C++ コード（Fabric、Yoga、Hermes）を使います。ほかの要素に覆われたボタンは、実機と同じように押せません。
- **未対応の機能を隠さない。** petasos が対応していないネイティブモジュールや関数をアプリが必要とすると、エラーで終了し、その名前を表示します。
- **ほかのツールと組み合わせられる。** コマンドラインから使うほか、コーディングエージェントに使わせたり、E2E テストフレームワークのエンジンにしたりできます。いま対応しているフレームワークは [e2e](#e2e-との連携) で、同じテストをシミュレータや実機でも動かせます。

| 確かめたいこと | petasos | シミュレータ、エミュレータ、実機 |
|---|---|---|
| 画面の表示、画面遷移、フォーム、リスト、タップやスワイプ | できる（数秒） | できる（時間がかかる） |
| OS が表示するもの（キーボード、権限のダイアログ、アラートやタブバー、シートの正確な見た目） | できない | できる |
| Swift、Kotlin、Objective-C、Java のコード、課金、カメラ、性能 | できない | できる |

## セットアップ

必要なものは次のとおりです。

- **アプリ:** Expo または React Native のアプリ。パッケージが `node_modules` にインストールされていること。React Native 0.88 と 0.89、Expo SDK 58 と 59 で動作を確認しています
- **Node:** 22.23 以降、または 24.8 以降
- **マシン:** macOS 14 以降の Apple シリコン搭載 Mac、または Ubuntu 24.04 などの Linux（glibc 2.39 以降）

アプリのディレクトリで、まず petasos が使えるかどうかを確認します。この段階でダウンロードするのは npm パッケージだけです。

```bash
npm install -D petasos
npx petasos doctor
```

使えることを確認したら、セットアップをしてアプリを開きます。

```bash
npx petasos init     # アプリを動かすプログラム（約 60 MB）をダウンロードし、petasos/ を作り、アプリを一度開く
npx petasos open     # アプリをバンドルして開き、画面の内容を表示する
```

新規作成した React Native アプリでは、次のように表示されます。

```
What is on the ios screen:

  generic 0,0,402,874
    text 65,230,271,29 "Welcome to React Native"
    text 152,283,97,17 "Version: 0.88.2"
    ...

Screenshot: petasos/build/ios.png
```

`open` は毎回アプリをバンドルするので、変更前の古いコードが表示されることはありません。リンクを渡すと最初の画面以外も開け、`--fill <target> <value>` や `--tap <target>` を順に繰り返して入力・タップ後の画面も確認できます。Mac では iOS、Linux では Android の画面を開きます。Apple のフォントが macOS にしか入っていないためです。次のように指定できます。

```bash
npx petasos open myapp://settings --platform android
npx petasos open --fill 'Email' 'alex@example.com' --tap 'Log in'
npx petasos open --fill 'タスク' '牛乳' --tap '追加'
```

ターゲットは画面に表示されている正確なテキスト、`accessibilityLabel`、`testID`（編集可能な入力欄の `placeholder` は `--fill` のみ対象）に一致し、見つからない場合や複数候補がある場合はエラーになります。ランナーのステップ引数と捕捉したステップエラーでは `--fill` の値を秘匿しますが、アプリが出力するコンソールログや警告、スクリーンショット、シェル履歴には入力値が含まれうるため、テストデータを使用してください。また `open` はモックや `petasos/network.mts` を使ったヘッドレス実行であり、モックの再現精度やネイティブ挙動・実機表示の代わりにはならないため、最終確認はシミュレータや実機で行ってください。

petasos が対応していないネイティブモジュールをアプリが使うと、`open` はその名前を表示し、エラーで終了します。[モック](#ネイティブモジュール)を用意すると解消します。

<details>
<summary><b><code>doctor</code> でライブラリのバージョンが合わないと表示されたら</b></summary>

アプリを動かすプログラム（ホストと呼びます）には、Reanimated、Worklets、Gesture Handler、Nitro Modules、MMKV、Unistyles の C++ コードが入っています。それぞれのバージョンは [host.json](host.json) に書いてあります。ホストは Expo SDK 58 用と SDK 59 用の 2 種類があり、petasos がアプリに合う方をダウンロードします。はじめの 3 つのライブラリは、2026 年 12 月時点で Expo が推奨するバージョンです。

Reanimated、Worklets、Gesture Handler には、パッチバージョンが違っていても、このホストで動くことをテストした組み合わせがあります（ホストの Reanimated が 4.8.1 で、アプリが 4.8.0 の場合など）。その場合、`doctor` は注意だけを表示します。それ以外の違いはアプリがクラッシュする原因になりうるため、`doctor` は問題として報告します。

petasos のためだけに、アプリのライブラリのバージョンを変えないでください。代わりに、[アプリに合わせたホストをビルド](CONTRIBUTING.md#build-the-host-yourself)（英語）できます。ビルドには、6 GB の空き容量と Android SDK の一部が必要です。ほかのバージョンの組み合わせは、実際に必要なアプリがあれば追加します。必要な場合は [Issue](https://github.com/kazutoyo/petasos/issues) で知らせてください。

</details>

### アプリのリクエストに応答する

既定ではアプリから外部サーバーへ接続しません。代わりに返すレスポンスを `petasos/network.mts` に書きます。レスポンスを書いていないリクエストは失敗し、`open` の結果に一覧で表示されます。

```ts
export function network(request: Request) {
  const { pathname } = new URL(request.url)
  if (pathname === '/v1/profile') return Response.json({ name: 'Alex' })
}
```

[WebSocket と HTTP ストリーミング](adapters/e2e/README.md#websocket-and-http-streaming)では、サーバープッシュや SSE のモック、テストサーバーへの接続方法を紹介しています。

## コーディングエージェントと使う

Linux マシンで作業するエージェントは、ふつう、変更したアプリの画面を見られません。petasos を使えば、エージェントがアプリを開き、画面の内容を読み、スクリーンショットを見られます。スキルは 2 つあり、1 つはアプリへのセットアップ用、もう 1 つはふだんの確認用です。

Claude Code では、プラグインとしてインストールします。

```
/plugin marketplace add kazutoyo/petasos
/plugin install petasos@petasos
```

そのあと、アプリのディレクトリで `/petasos:setup` を実行します。Codex などのエージェントでは、次のコマンドでスキルをインストールし、「petasos をセットアップして」と頼みます。

```bash
npx skills add kazutoyo/petasos -y
```

セットアップの途中で、`AGENTS.md` か `CLAUDE.md` に次の説明を追加するかどうかを聞かれます。追加することをおすすめします。エージェントがスキルを読むのは作業に関係がありそうなときだけですが、この 2 つのファイルは必ず読むためです。

```md
## petasos でアプリを確認する

画面や操作の流れを変更したら `npx petasos open` を実行する。ほかの画面は `npx petasos open myapp://path` で開く。完了したと報告する前に、表示された内容を読み、`petasos/build/` のスクリーンショットを確認する。実機での確認ではないので、結果を報告するときはそのことを書く。
```

スキルには、ネイティブのソースを読んでモックを書く手順と、ネイティブコードが返す値を推測で書かないようにする指示も入っています。それでも、エージェントが書いた値は自分で確認してください。値が間違っていると、問題に気づけないことがあります。

### 文字サイズ別に操作を検証する

petasos 0.6.0 以降 で、小型画面・標準文字と 2 倍の文字サイズを指定して testID でボタンを確認します。

```bash
npx petasos verify --device iphone-se --font-scale 1,2 --reachable id:submit
```

Linux では `pixel-9` を使うと Android のフォントで確認できます。

### アプリを起動したまま操作する

[デモアプリ Pressing](https://github.com/kazutoyo/petasos/tree/main/example/pressing) で、レコードを探してカートに追加し、画面の差分を確認できます。

リポジトリの `example/pressing` で `npm ci`、`npm start` の順に実行します。起動後、別のターミナルで同じディレクトリを開き、`npm run demo` を実行してください。終了時は `npx petasos close` を使います。

アプリのディレクトリで `npx petasos serve` を実行すると、最初の画面が Semantic Tree で表示され、アプリはそのまま起動し続けます。別のターミナルで同じディレクトリを開き、実際に表示された参照 ID を使って操作します。

```bash
npx petasos snapshot -i
npx petasos fill @e1 me@example.com
npx petasos fill @e2 demo-password
npx petasos key Enter
npx petasos keyboard dismiss
npx petasos press @e3
npx petasos advance 900
npx petasos swipe 200 650 200 250 --duration 250
npx petasos back
npx petasos screenshot login.png
npx petasos diff snapshot
npx petasos snapshot --json
npx petasos close
```

`npx petasos diff snapshot` は、直近の `serve`、`snapshot`、または `diff snapshot` から変わった行を表示します。削除は `-`、追加は `+` で示します。操作後の自動表示では比較基準は変わりません。`-i` は比較する両方の画面を操作要素に絞ります。`--json` では `changes` 配列に `type` と `line` を返します。

操作するたびに新しい画面が表示されます。`-i` で操作要素だけを表示し、`--json` で構造化された結果を取得できます。無効な要素には `disabled` が付きます。`press` は `tap` とも書けます。コマンドの間は仮想時間が止まり、入力やタップの後に 32 ミリ秒進みます。タイマーや画面遷移を進めるには `advance` を使います（1 回につき 0〜60000 ミリ秒）。

`swipe` はビューポート内の論理座標で指定し、時間は 1〜5000 ミリ秒です（既定は 300 ミリ秒）。`back` はプラットフォームの戻る操作を行い、戻る画面がない場合は失敗します。`keyboard dismiss` はソフトウェアキーボードを閉じ、`key Enter` と `key Backspace` はフォーカス中の入力欄にそのキーを送ります。

`npx petasos screenshot [path.png]` は、仮想時間を進めず、diff の比較基準も変えずに PNG を保存します。既定のセッションでは `petasos/build/session.png` に保存し、名前付きセッションにはそれぞれ別のファイル名を使います。相対パスはコマンドを実行したディレクトリから解決します。セッションでは secure text entry がスクリーンショットでマスクされますが、通常の入力欄に見えている文字は写ります。

参照 ID はセッション内でのみ有効です。画面遷移やラベル変更後は最新の表示を確認してください。`serve --session alpha` で独立したセッションを起動し、各コマンドの末尾に `--session alpha` を付けます。コード変更後は `reload --session alpha` を実行し、新しい画面の表示を待ちます。[セッションの詳細](docs/session-lifecycle.md)も参照してください。通信にはローカルの Unix ソケットを使い、スクリーンショットは自動撮影しません。

1 回だけ画面を確認して画像も保存する場合は `npx petasos open --semantic` または `npx petasos open -i` を使います。`--json` を付けると `semanticTree.nodes` に結果が入ります。単発の実行では参照 ID は付きません。

```bash
npx petasos find --role textbox --name Email
npx petasos fill --id email me@example.com
npx petasos fill Password demo-password
npx petasos wait --id login --enabled
npx petasos press "Log in" --diff
npx petasos wait "Cart: 0" --timeout 3000
npx petasos scroll --id list until "Item 300" --diff
```

セレクターは参照 ID、表示ラベル、`--id`（testID）、`--role` と任意の `--name` で完全一致検索します。複数一致した場合は操作を中止します。

`wait` は仮想時間を進めながら表示を待ちます。既定は 5000 ミリ秒で、`--timeout` で変更できます。`--hidden` は非表示、`--enabled` は有効になるまで待ちます。`wait --idle` は 追跡対象のアニメーション、遅延ジョブ、通信がなく、Semantic Tree が 256 ミリ秒変化しないことを確認します。通信やタイマーの完了を確認するには、期待する画面の要素を指定してください。

`scroll` の方向は up、down、left、right です。スクロール領域を省略すると画面中央付近から操作します。`until` は下方向に最大 100 回スクロールします。操作に `--diff` を付けるとその操作の前後だけを比較します。`serve --output diff` でこれを既定にしても、`snapshot` で画面全体を取得できます。

[記録と再生](https://github.com/kazutoyo/petasos/blob/main/docs/session-flows.md) · [診断](https://github.com/kazutoyo/petasos/blob/main/docs/session-diagnostics.md) · [仮想時計](https://github.com/kazutoyo/petasos/blob/main/docs/session-clock.md) · [MCP](https://github.com/kazutoyo/petasos/blob/main/docs/session-mcp.md)

## e2e との連携

この連携は必須ではありません。[e2e](https://github.com/e2e-inc/e2e) は、同じテストをシミュレータや実機で動かせるテストフレームワークです。petasos は、e2e がテストを動かすエンジンとして使えます。e2e をインストールし、`e2e.config.ts` に target を追加します。

```bash
npm install -D e2e@0.26.1 @e2e-dev/core@0.26.1
```

```ts
import { petasos } from 'petasos/e2e'

export default {
  tests: 'e2e/*.e2e.ts',
  targets: [
    { name: 'petasos', engine: petasos(), app: { linkBase: 'myapp://' } },
    // シミュレータや実機の target はそのまま残せる
  ],
}
```

```bash
npx e2e run --target petasos
```

これで、e2e がアプリをバンドルし、petasos でテストを動かします。`app.screenshot('01-empty')` や `app.screenshot('01-初期状態')` は安全な Unicode ファイル名（例: `01-empty.png`、`01-初期状態.png`）で保存され、パストラバーサルや同名衝突を避けつつ、ラベル省略時は UUID にフォールバックします。`petasos/network.mts` に書いたレスポンスが使われるのは petasos だけです。同じテストを実機で動かすには、同じ内容を返すテスト用のサーバーが必要です。設定の項目、スクリーンショット、動画の録画、実機との比較方法は [petasos for e2e](adapters/e2e/README.md)（英語）で説明しています。

e2e は実行後に匿名の利用統計を送ります。`E2E_TELEMETRY_DISABLED=1` で止められます。

## CI やクラウドで動かす

プルリクエストごとにアプリを動かし、壊れた変更をマージ前に見つけるために使います。シミュレータがいらないので、普通の Linux のジョブで動きます。見つけられる問題は、実行するコマンドによって違います。

| コマンド | 見つけられる問題 |
|---|---|
| `npx petasos open` | 変更やライブラリの更新で、アプリが起動しなくなった。モックのないネイティブコードを使うようになった |
| `npx e2e run --target petasos` | 上の問題に加えて、テストに書いた操作や表示が期待どおりでなくなった |

`open` は画面の内容が正しいかどうかを判定しないので、起動の確認にだけ使えます。ログインのような操作の流れも確かめるには、[e2e のテスト](#e2e-との連携)を使ってください。

`petasos/`、`package.json`、ロックファイルをコミットします。あとは一般的な Linux のジョブと同じです。GitHub Actions なら次のように書きます。

```yaml
jobs:
  petasos:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with: { node-version: 24, cache: npm }
      - run: npm ci
      - run: npx petasos open   # テストがあれば npx e2e run --target petasos
```

コーディングエージェントのクラウド環境では、Ubuntu 24.04 を使います。npm と GitHub に接続できるうちに実行されるように、次のコマンドをセットアップスクリプトに書きます。

```bash
npm ci && npx petasos fetch   # ホストは ~/.cache/petasos に保存される
```

そのあとは `open` もテストもネットワークに接続せずに実行できます。petasos の CI では、CPU 1 つ、メモリ 2 GB の普通の Ubuntu コンテナで、新規作成した React Native アプリに petasos をインストールし、アプリを開くところからテストまでをオフラインで実行しています。大きなアプリではさらに多くのメモリが必要です。37 MB のバンドルをコンパイルしたときは、1.7 GB のメモリを使いました。Claude Code のクラウド環境（CPU 4 つ、メモリ 15 GB）でも、新規作成した React Native アプリがこの手順だけで動きました。`init` はホストのダウンロードを含めて 11 秒、`open` は 2 秒でした。

## ネイティブモジュール

petasos で動くのは JavaScript と C++ です。Swift、Objective-C、Kotlin、Java は動きません。そのため、これらの言語で書かれたネイティブモジュールには、代わりに値を返す短い JavaScript が必要です。この JavaScript を**モック**と呼びます。

| アプリが使うもの | 必要な作業 |
|---|---|
| Reanimated、Worklets、Gesture Handler、Nitro Modules、MMKV、Unistyles | `doctor` でバージョンに問題がなければ、作業は必要ありません。ライブラリ自身の C++ コードが動きます |
| 下の一覧にあるモジュール | たいていは必要ありません。アプリの `package.json` に合わせて必要なランタイムモジュールだけが自動で読み込まれます（`--modules <spec>` または `PETASOS_MODULES` で `core` / `all` / `expo,screens` / `-expo-ui` のように上書き可能） |
| そのほかのモジュールや自作のモジュール | アプリが使う関数の分だけ、モックを書きます |

<details>
<summary><b>モックのあるモジュール</b></summary>

- **Expo:** Apple Authentication、Application、Asset、Audio、Background Fetch、Background Task、Battery、Blur、Brightness、Calendar、Cellular、Clipboard、Constants、Contacts、Crypto、Device、Document Picker、Fetch、File System、Font、Haptics、Image、Image Picker、Intent Launcher、Keep Awake、Linear Gradient、Linking、Localization、Location、Media Library、Navigation Bar、Network、Notifications、Print、Router（ネイティブのスタックとタブを含む）、Screen Capture、Screen Orientation、Secure Store、Sensors、Sharing、Speech、Splash Screen、Status Bar、Store Review、Symbols、System UI、Task Manager、Tracking Transparency、UI、Updates、Video、Web Browser
- **コミュニティ:** AsyncStorage、DateTimePicker、Device Info、Edge to Edge、Keyboard Controller、Lottie、NetInfo、Pager View、Safe Area Context、Screens、SVG
- **React Native Firebase:** App、Analytics、Auth、Crashlytics、Messaging、Remote Config

Camera、Maps、Skia、SQLite、Stripe、WebView などのモックは、まだありません。

モックには、ハードウェアも利用者のデータもありません。カメラ、位置情報、連絡先、写真をアプリが使おうとすると、権限があっても、petasos にない機能として報告します。ネットワークは、常に Wi-Fi に接続した状態です。

Lottie は仮想時間に合わせて進み、`onAnimationLoaded`、`onAnimationFailure`、`isCancelled` 付きの `onAnimationFinish` を送ります。`play`、`pause`、`resume`、`reset` の各コマンドは、`play(-1, -1)` と逆方向のフレーム範囲を含めて動きます。オブジェクト形式の JSON を読み、シェイプレイヤー、グループ、パス、楕円、矩形、トランスフォーム、キーフレーム、単色レイヤー、埋め込み画像を描画します。グラデーション、トリムパス、パスの結合、リピーター、マスク、トラックマット、テキスト、プリコンポジション、外部画像、`.lottie` アーカイブには対応していません。アニメーションがこれらを使うと、テストを失敗させずにレポートへ名前を出します。

Expo UI は、`Text`、`Button`、`Switch`、`Checkbox`、`Slider`、`Picker`、`TextInput`、`List`、`ScrollView`、`BottomSheet` などの共通コンポーネントが動きます。動作はネイティブに合わせていますが、見た目は似せたものです。主なコンポーネントの大きさは、Pixel 9 のエミュレータと iPhone 17 のシミュレータで比べて合わせました。

`Alert.alert()` と日付のピッカーは実機と同じように開き、テストからはほかのボタンと同じようにタップできます。入力欄のあるアラート、日付のピッカーの Material デザイン、Android の時計のキーボード入力には対応していません。

音声と動画は再生の動作だけを再現し、音も映像も出ません。権限の要求は拒否されます。e2e のテストでは、[許可したり、ダイアログに答えたりできます](adapters/e2e/README.md#permissions)。

</details>

最初の画面に必要なモックがなければ、`init` がネイティブのソースコードをもとに下書きを作り、`petasos/mocks.js` に書き込みます。ほかのモジュールの下書きは `npx petasos draft . MyScanner` で表示できます。下書きには、モジュールの関数がコメントとして並んでいます。そのうちアプリが使う関数について、返す値を自分で書くか、コーディングエージェントに書かせます。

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

値を書いていない関数をアプリが呼ぶと、petasos はエラーで終了し、その関数の名前を表示します。モックの書き方は[スキル](skills/petasos/SKILL.md#write-a-mock)（英語）に詳しく書いてあり、エージェントを使わない場合にも参考になります。

## どこまで信頼できるか

画面が開けば JavaScript とレイアウトが、テストが通ればさらにタッチの処理も動いていることを確認できます。ただし、次のことは分かりません。

- モックや `network.mts` に書いた値が本物と同じかどうか。間違った値を書いても、petasos では検出できません
- なくてもアプリが動くモジュールについて、実機でも同じ動作になるかどうか。petasos がそのモジュールに対応していなくても、アプリが処理を続けられれば、エラーになりません
- 見た目がすべて正しいかどうか。SVG の文字など、表示されていなくてもエラーにならないものがあります。スクリーンショットで確かめてください
- ネイティブコードが動くかどうか、リリースビルドが実機で起動するかどうか

petasos が使う React Native の C++ コードは、アプリと同じバージョンではなく、2026 年 12 月時点の main ブランチのものに固定しています。petasos の土台になっているスクリーンショット、文字のレイアウト、入力欄のコードが、当時の最新リリース 0.89.1 にはまだ入っていなかったためです。

e2e のポッドキャストアプリのテスト 7 本を petasos とシミュレータ、エミュレータで動かし、42 ある操作のたびに、画面に表示された要素の名前、文字、状態、位置を比べました。結果が一致したのは、iPhone 17 のシミュレータとの比較で 41 回、Pixel 9 のエミュレータとの比較で 40 回でした。位置の差は 12 ポイントまでなら一致とみなしています。ただし、この比較の前に、同じアプリを使って petasos を修正しています。そのため、ほかのアプリでは違いがもっと出ると考えてください。大きな製品アプリ 1 つのテスト 5 本も動きますが、こちらはまだ実機やシミュレータと比べていません。実機との既知の違いは [RFC 0001](docs/rfcs/0001-headless-host.md#known-differences-from-a-device)（英語）にまとめています。たとえば、ピンチ操作や、画面を引っ張って更新する操作はできません。

### 速さ

冒頭の録画ではこの 7 本を `--optimize` 付きで動かしています。このオプションを付けない既定の設定では 2.6 秒かかります。コードを変更してからテストの結果が出るまでの時間は、iOS か Android の片方だけなら約 5 秒です。内訳は、バンドルが 1.4 秒、コンパイルが 1.0 秒、テストが 2.6 秒です。初回はバンドルに 5.8 秒かかります。[すべての計測結果](docs/rfcs/0001-headless-host.md#measurements)（英語）

## ほかのツールとの違い

- **Detox と Maestro** は、ネイティブコードも含めたアプリ全体を、シミュレータや実機で動かします。今のところ、Detox や Maestro のテストは petasos では動きません。今あるテストは残したまま、アプリを変更している途中の素早い確認に petasos を使えます。
- **Jest と React Native Testing Library** は、ネイティブの部分をモックに置き換え、レイアウトを計算せずにコンポーネントを描画します。petasos はアプリ全体を動かし、レイアウト、スクロール、タッチも実際に処理します。

## 詳しい資料

- [ドキュメントサイト](https://kazutoyo.github.io/petasos/ja/)（[English](https://kazutoyo.github.io/petasos/) / [`llms.txt`](https://kazutoyo.github.io/petasos/llms.txt)）: セットアップ、CLI リファレンス、e2e 連携、モックと契約検証
- [RFC 0001](docs/rfcs/0001-headless-host.md)（英語）: 設計、比較した方式、計測結果、実機との既知の違い
- [ロードマップ](docs/roadmap.md)（英語）: 今後の予定
- [CONTRIBUTING.md](CONTRIBUTING.md)（英語）: petasos の開発と、ホストのビルド
- [Issues](https://github.com/kazutoyo/petasos/issues): アプリが動かないときは教えてください。その際、アプリの非公開の情報は書かないでください
- [セキュリティ](SECURITY.md)（英語）: 脆弱性の報告方法と、パッケージを作って公開する仕組み

名前は、ギリシャ神話のヘルメスがかぶる翼のついた帽子「ペタソス」から取りました。

## ライセンス

[MIT](LICENSE) です。他のプロジェクトのコードを元にした部分は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) にまとめています。録画に映っているのは、e2e の[ポッドキャストのデモアプリ](https://github.com/e2e-inc/e2e-react-native)（MIT）です。
