# CLAUDE.md

このファイルは、このリポジトリで作業する Claude Code (claude.ai/code) 向けのガイドです。

## 概要

請求書を登録し、承認・却下する API。[Hono](https://hono.dev) で書いた Cloudflare Worker で、`create-hono` の Cloudflare Workers テンプレートから作った。`src/index.ts` が Hono アプリを Worker の default export として公開する（エントリーポイントは `wrangler.jsonc` の `main`）。

## 作業ルール

- **仕様は [docs/spec.md](docs/spec.md) を正とする。** コードと仕様が食い違ったら仕様に合わせる。仕様自体を変えたほうがよさそうなときは、勝手に変えずに提案する。
- **入力チェックは zod で書く。** スキーマは `src/schemas.ts` に置き、`src/validation.ts` の `validate()` を通して使う。手書きの `if` による入力チェックは書かない。
- **1ステップ終わるごとに止まって、ユーザーの確認を待つ。** 次のステップには、確認をもらってから進む（ステップは spec.md の「実装ステップ」を基準にする）。
- **ファイルを変更する前に、何をなぜ変えるかを先に説明する。**
- 各ステップの最後に `npx tsc --noEmit` と `app.request()` で動作を確認する。
- ファイルの変更は、シェルのコマンドではなく、編集ツールで行う。

## コマンド

- `npm install`: 依存関係（`hono`、`zod`、`typescript`、`wrangler`）を入れる。`package-lock.json` があるが、`pnpm-workspace.yaml`（`esbuild` と `workerd` のビルドスクリプトを許可する設定）もあるので、npm と pnpm のどちらでも使える。
- `npm run dev`: `wrangler dev`（Miniflare）でローカル実行する。KV、D1、R2 などのローカル状態は `.wrangler/`（gitignore 済み）に保存される。
- `npm run deploy`: `wrangler deploy --minify` で Cloudflare にデプロイする。
- `npm run cf-typegen`: `wrangler.jsonc` から型を生成し、`worker-configuration.d.ts` に出力する（`CloudflareBindings` と Workers ランタイムの型を含む）。バインディングを追加・変更したら再実行する。
- 型チェック: `npx tsc --noEmit`

テストランナー、リンター、ビルド手順はない。Wrangler が TypeScript を直接バンドルする。

## 構成

- `src/index.ts`: ルート定義とハンドラー、メモリ上の保存先（`invoices` 配列）、状態遷移のチェック（`assertStatus`）、`app.notFound` と `app.onError`。
- `src/schemas.ts`: zod のスキーマとエラーメッセージ（日本語）。body は `z.strictObject` で、未知の項目はエラーにする。
- `src/validation.ts`: `readJsonBody()`（JSON として読めなければ 400 `INVALID_JSON`）と `validate()`（失敗したら 400 `VALIDATION_ERROR` を返し、zod の issue をすべて `details` にまとめる）。
- `src/errors.ts`: `ApiError` とエラーコード。ハンドラーで `throw new ApiError(...)` すると、`app.onError` が仕様どおりの形式 `{ error: { code, message, details? } }` で返す。
- `docs/spec.md`: 仕様書。データの型、エンドポイント、状態遷移、入力チェック、エラー形式、ID の決め方、実装ステップを書いている。

## アーキテクチャのメモ

- **保存先**: 今はモジュールスコープの配列に保存している。データは Worker のインスタンスごとに別々で、再起動すると消える。将来 D1 に移す予定で、そのときも `inv_` + UUID の ID をそのまま主キーにする。
- **エラー処理**: 想定内のエラーはすべて `ApiError` を throw して返す。想定外のエラーは `onError` が 500 `INTERNAL_ERROR` として返し、中身はレスポンスに出さずに `console.error` でログに出す。
- **バインディング**: Worker のバインディング（vars、KV、R2、D1、AI、observability）は `wrangler.jsonc` で宣言する。コメントアウトした例が書いてある。追加したら `cf-typegen` を実行し、アプリを `new Hono<{ Bindings: CloudflareBindings }>()` で型付けすると、`c.env` からバインディングを使える。アプリはまだバインディングで型付けしていない。
- **ランタイム**: Node ではなく Workers ランタイム。Node の API を使うには `wrangler.jsonc` に `"compatibility_flags": ["nodejs_compat"]` が必要。`tsconfig.json` は `lib: ["ESNext"]` だけで DOM と Node の型は入れていない。`crypto.randomUUID()` などの Workers の型は、`types` に指定した `./worker-configuration.d.ts` から読み込む。
- **JSX**: `tsconfig.json` で `hono/jsx` を JSX ランタイムにしているので、`.tsx` で React なしに Hono の JSX で HTML を出せる。
- **ローカルのシークレット**: `wrangler.jsonc` の `vars` ではなく `.dev.vars`（gitignore 済み）に置く。
