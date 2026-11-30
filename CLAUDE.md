# CLAUDE.md

このファイルは、このリポジトリで作業する Claude Code (claude.ai/code) 向けのガイドです。

## 概要

請求書を登録し、承認・却下する API。[Hono](https://hono.dev) で書いた Cloudflare Worker で、`create-hono` の Cloudflare Workers テンプレートから作った。`src/index.ts` が Hono アプリを Worker の default export として公開する（エントリーポイントは `wrangler.jsonc` の `main`）。

## 作業ルール

- **仕様は [docs/spec.md](docs/spec.md) を正とする。** コードと仕様が食い違ったら仕様に合わせる。仕様自体を変えたほうがよさそうなときは、勝手に変えずに提案する。
- **入力チェックは zod で書く。** スキーマは `src/schemas.ts` に置き、`src/validation.ts` の `validate()` を通して使う。手書きの `if` による入力チェックは書かない。
- **1ステップ終わるごとに止まって、ユーザーの確認を待つ。** 次のステップには、確認をもらってから進む（ステップは spec.md の「実装ステップ」を基準にする）。
- **ファイルを変更する前に、何をなぜ変えるかを先に説明する。**
- 各ステップの最後に `npx tsc --noEmit` で型を確認する。D1 を使う処理は `wrangler dev` と curl で動作を確認する。
- ファイルの変更は、シェルのコマンドではなく、編集ツールで行う。

## コマンド

- `npm install`: 依存関係（`hono`、`zod`、`typescript`、`wrangler`）を入れる。`package-lock.json` があるが、`pnpm-workspace.yaml`（`esbuild` と `workerd` のビルドスクリプトを許可する設定）もあるので、npm と pnpm のどちらでも使える。
- `npm run dev`: `wrangler dev`（Miniflare）でローカル実行する。KV、D1、R2 などのローカル状態は `.wrangler/`（gitignore 済み）に保存される。
- `npm run deploy`: `wrangler deploy --minify` で Cloudflare にデプロイする。
- `npm run cf-typegen`: `wrangler.jsonc` から型を生成し、`worker-configuration.d.ts` に出力する（`CloudflareBindings` と Workers ランタイムの型を含む）。バインディングを追加・変更したら再実行する。
- 型チェック: `npx tsc --noEmit`

テストランナー、リンター、ビルド手順はない。Wrangler が TypeScript を直接バンドルする。

## 構成

- `src/index.ts`: ルート定義とハンドラー、D1 の読み書き（行の変換 `toInvoice`、状態つき更新 `updateWhenStatus`）、`app.notFound` と `app.onError`。
- `migrations/`: D1 のマイグレーション（`0001_create_invoices.sql` が `invoices` テーブルを作る）。
- `src/schemas.ts`: zod のスキーマとエラーメッセージ（日本語）。body は `z.strictObject` で、未知の項目はエラーにする。
- `src/validation.ts`: `readJsonBody()`（JSON として読めなければ 400 `INVALID_JSON`）と `validate()`（失敗したら 400 `VALIDATION_ERROR` を返し、zod の issue をすべて `details` にまとめる）。
- `src/errors.ts`: `ApiError` とエラーコード。ハンドラーで `throw new ApiError(...)` すると、`app.onError` が仕様どおりの形式 `{ error: { code, message, details? } }` で返す。
- `docs/spec.md`: 仕様書。データの型、エンドポイント、状態遷移、入力チェック、エラー形式、ID の決め方、実装ステップを書いている。

## アーキテクチャのメモ

- **保存先**: D1（バインディング名 `DB`、データベース名 `invoice-db`）。Cloudflare アカウントがないので**ローカル専用**で、`wrangler.jsonc` の `database_id` はわざと仮の値（`local-only`）にしている。`--remote` を付けたコマンドや `deploy` は実行しない。
  - マイグレーションの適用: `npx wrangler d1 migrations apply invoice-db --local`
  - 中身の確認: `npx wrangler d1 execute invoice-db --local --command "SELECT ..."`
  - ローカルのデータは `.wrangler/state/v3/d1/` に保存される。
  - 列名は snake_case で、API の camelCase とは `toInvoice()` で変換する。ID は `inv_` + UUID の文字列をそのまま主キーにしている。
  - 状態を変える更新は `UPDATE ... WHERE id = ? AND status = ?` で行い、状態の確認と更新を 1 回の SQL で済ませる（同時リクエストで二重に承認されないようにするため）。
  - D1 のバインディングは `wrangler dev` でしか渡らないので、D1 を使う処理の動作確認は `wrangler dev` を起動して行う。
- **エラー処理**: 想定内のエラーはすべて `ApiError` を throw して返す。想定外のエラーは `onError` が 500 `INTERNAL_ERROR` として返し、中身はレスポンスに出さずに `console.error` でログに出す。
- **バインディング**: Worker のバインディング（vars、KV、R2、D1、AI、observability）は `wrangler.jsonc` で宣言する。コメントアウトした例が書いてある。追加したら `cf-typegen` を実行する。アプリは `new Hono<{ Bindings: CloudflareBindings }>()` で型付けしているので、`c.env` からバインディングを使える。
- **ランタイム**: Node ではなく Workers ランタイム。Node の API を使うには `wrangler.jsonc` に `"compatibility_flags": ["nodejs_compat"]` が必要。`tsconfig.json` は `lib: ["ESNext"]` だけで DOM と Node の型は入れていない。`crypto.randomUUID()` などの Workers の型は、`types` に指定した `./worker-configuration.d.ts` から読み込む。
- **JSX**: `tsconfig.json` で `hono/jsx` を JSX ランタイムにしているので、`.tsx` で React なしに Hono の JSX で HTML を出せる。
- **ローカルのシークレット**: `wrangler.jsonc` の `vars` ではなく `.dev.vars`（gitignore 済み）に置く。
