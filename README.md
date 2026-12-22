# Showote

GitHubのプライベートリポジトリにあるObsidianのvaultを、iPhoneなどのブラウザで **見るだけ** のウェブアプリ（PWA）です。

- サーバーなし：ブラウザから GitHub API（api.github.com）を直接読みます
- ノートはこのリポジトリに含まれません。アプリのコードだけを公開します
- 一度開いたノートは端末内（IndexedDB）に保存され、オフラインでも読めます

## できること

- フォルダツリー、最新のデイリーノート、最近開いたノート
- Obsidianの書式：`[[リンク]]`、`[[ノート#見出し|別名]]`、`![[画像.png|300]]`、`![[ノート]]` の埋め込み、`#タグ`、コールアウト（`> [!note]`、折りたたみ `[!tip]-`）、プロパティ（frontmatter）、`==ハイライト==`、チェックリスト、脚注、`%%コメント%%` の非表示
- 数式（`$...$`、`$$...$$`、KaTeX）、Mermaid の図（```` ```mermaid ````）
- Canvas（`.canvas`）の表示：ドラッグで移動、ピンチ・ボタンで拡大縮小
- 目次（見出しが2つ以上のノートで、右下のボタンから開く）
- ノート名・本文・`#タグ` の検索、バックリンク
- ライト／ダークモード、iPhoneのホーム画面に追加して使う

KaTeX と Mermaid は、数式や図があるノートを開いたときだけ読み込みます。

編集・pushの機能はありません（読み取り専用）。

## 使い方

### 1. 読み取り専用のトークンを作る

GitHub → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**

| 項目 | 値 |
|---|---|
| Token name | `showote-readonly` など |
| Expiration | 期限を設定する（例: 90日〜1年） |
| Repository access | **Only select repositories** → ノートのリポジトリだけ |
| Permissions → Contents | **Read-only** |

### 2. アプリを開いて設定する

アプリを開くと設定画面が出るので、ユーザー名・リポジトリ名・ブランチ・トークンを入力して「保存して接続」。

### 3. iPhoneのホーム画面に追加する

Safariでアプリを開く → 共有ボタン → **ホーム画面に追加**。ホーム画面から開くと全画面のアプリとして動きます。

## セキュリティ

> [!WARNING]
> **このアプリを公開する GitHub アカウントでは、ほかのサイトを GitHub Pages で公開しないでください。**
> 同じアカウントの Pages のサイトは、すべて `https://<ユーザー名>.github.io` という同じサイト（同一オリジン）として扱われます。そのため、ほかのサイトのスクリプトから、このアプリが端末に保存したトークン（localStorage）とノート（IndexedDB）を読めてしまいます。
> ほかにも Pages を使いたいときは、このアプリを専用の GitHub アカウント（または Organization）で公開するか、独自ドメインで公開してください。
> アプリは1日1回、同じアカウントのほかの公開リポジトリで Pages が有効になっていないかを確認します（トークンは使わず、公開情報だけを見ます）。見つかったときは画面の上に警告を出します。設定画面の「今すぐ確認」で手動でも確認できます。

- トークンはその端末のブラウザ内（localStorage）にだけ保存され、api.github.com にだけ送信されます
- 本番ビルドには Content-Security-Policy を設定し、通信先を GitHub API に限定しています
- ノートのHTMLは DOMPurify で無害化してから表示します
- 端末をなくしたら、GitHubでトークンを削除（Revoke）してください
- 設定画面の「設定とデータをすべて削除」で、トークンと保存済みノートを消せます

## 開発

```bash
npm install
npm run dev      # 開発サーバー（http://localhost:5173）
npm test         # テスト
npm run build    # dist/ に本番ビルド
npm run icons    # アイコンを作り直す
```

同じWi-FiのiPhoneから確認するには `npm run dev -- --host` で起動し、表示されたアドレスをiPhoneのSafariで開きます。

## 公開（GitHub Pages）

1. GitHubにこのアプリ用のリポジトリを作って push する（無料プランでは public にする必要があります。コードに秘密情報は含まれません）
2. リポジトリの **Settings → Pages → Build and deployment → Source** を **GitHub Actions** にする
3. `main` に push すると `.github/workflows/deploy.yml` がテスト・ビルドして公開します
4. 公開先：`https://<ユーザー名>.github.io/<リポジトリ名>/`
5. **このアカウントでは、ほかのリポジトリで Pages を有効にしない**（上の「セキュリティ」を参照）
