# CLAUDE.md

このファイルは、このリポジトリで作業する Claude Code (claude.ai/code) 向けのガイドです。

## 概要

請求書を登録し、承認・却下する API。[Hono](https://hono.dev) で書いた Cloudflare Worker で、`create-hono` の Cloudflare Workers テンプレートから作った。`src/index.ts` が Worker の default export として `{ fetch: app.fetch, queue: handleQueue }` を公開する。HTTP は Hono アプリが、キューのメッセージは `src/consumer.ts` が受け取る（エントリーポイントは `wrangler.jsonc` の `main`）。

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
- `npm run cf-typegen`: `wrangler.jsonc` から型を生成し、`worker-configuration.d.ts` に出力する（`CloudflareBindings` と Workers ランタイムの型を含む）。バインディングを追加・変更したら再実行する。**`.dev.vars` がない状態で実行する**（あると、ローカル確認用のフラグまで `CloudflareBindings` に入ってしまう。フラグの型は `src/env.ts` に書いてある）。
- 型チェック: `npx tsc --noEmit`

テストランナー、リンター、ビルド手順はない。Wrangler が TypeScript を直接バンドルする。

## 構成

- `src/index.ts`: ルート定義とハンドラー、D1 の読み書き（行の変換 `toInvoice`、状態つき更新 `updateWhenStatus`）、承認イベントの送信（`sendInvoiceApproved`）、`app.notFound` と `app.onError`、Worker の default export。
- `src/consumer.ts`: キューの consumer（`handleQueue`）。`invoice-events` のメッセージを冪等に処理し、`invoice-events-dlq` のメッセージはエラーとしてログに出す。
- `src/messages.ts`: キューのメッセージの zod スキーマ（`invoiceApprovedMessageSchema`）と `eventId` の決め方。送る側と受け取る側の両方で使う。
- `src/env.ts`: Worker の環境の型 `Env`（`CloudflareBindings` とローカル確認用のフラグ）。
- `migrations/`: D1 のマイグレーション。
  - `0001_create_invoices.sql`: `invoices` テーブルを作る。
  - `0002_make_invoices_strict.sql`: `invoices` を STRICT に作り直す。
  - `0003_create_processed_events.sql`: 処理済みのイベントを記録する `processed_events` テーブルを作る。
- `src/schemas.ts`: zod のスキーマとエラーメッセージ（日本語）。body は `z.strictObject` で、未知の項目はエラーにする。
- `src/validation.ts`: `readJsonBody()`（JSON として読めなければ 400 `INVALID_JSON`）と `validate()`（失敗したら 400 `VALIDATION_ERROR` を返し、zod の issue をすべて `details` にまとめる）。
- `src/errors.ts`: `ApiError` とエラーコード。ハンドラーで `throw new ApiError(...)` すると、`app.onError` が仕様どおりの形式 `{ error: { code, message, details? } }` で返す。
- `docs/spec.md`: 仕様書。データの型、エンドポイント、状態遷移、入力チェック、エラー形式、ID の決め方、承認イベント（Queues）、実装ステップを書いている。

## アーキテクチャのメモ

- **保存先**: D1（バインディング名 `DB`、データベース名 `invoice-db`）。Cloudflare アカウントがないので**ローカル専用**で、`wrangler.jsonc` の `database_id` はわざと仮の値（`local-only`）にしている。`--remote` を付けたコマンドや `deploy` は実行しない。
  - マイグレーションの適用: `npx wrangler d1 migrations apply invoice-db --local`
  - 中身の確認: `npx wrangler d1 execute invoice-db --local --command "SELECT ..."`
  - ローカルのデータは `.wrangler/state/v3/d1/` に保存される。
  - 列名は snake_case で、API の camelCase とは `toInvoice()` で変換する。ID は `inv_` + UUID の文字列をそのまま主キーにしている。
  - 状態を変える更新は `UPDATE ... WHERE id = ? AND status = ?` で行い、状態の確認と更新を 1 回の SQL で済ませる（同時リクエストで二重に承認されないようにするため）。
  - D1 のバインディングは `wrangler dev` でしか渡らないので、D1 を使う処理の動作確認は `wrangler dev` を起動して行う。
- **承認イベント（Queues）**: 承認したら、キュー `invoice-events`（バインディング `INVOICE_EVENTS`）にメッセージを送り、同じ Worker の consumer が受け取る（仕様は docs/spec.md「7. 承認イベント」）。D1 と同じく**ローカル専用**で、リモートのキューは作らない。
  - 送信に失敗しても、承認は確定しているので 200 を返し、ログを出すだけにする。
  - 冪等性: consumer は処理の前に `eventId` を `processed_events` に `INSERT ... ON CONFLICT DO NOTHING` で登録し、登録できたときだけ処理する。失敗したら登録を消してから `retry()` する。
  - 1 秒おきに最大 3 回まで再試行し（計 4 回）、それでも失敗したら `invoice-events-dlq` に移る。DLQ の consumer はエラーとしてログを出して ack する。
  - キューも `wrangler dev` でしか動かない。consumer のログは `[invoice-events]` か `[invoice-events-dlq]` で始まるので、`wrangler dev` の出力で確かめる。
  - ローカル確認用のフラグは `.dev.vars` にだけ書く（`wrangler.jsonc` の `vars` には入れない）。`.dev.vars` を変えたら `wrangler dev` を起動し直す。
    - `SIMULATE_DUPLICATE_SEND=true`: 同じメッセージを 2 回送る（冪等性の確認用）。
    - `SIMULATE_CONSUMER_FAILURE=true`: consumer の処理がわざと失敗する（DLQ の確認用）。
- **エラー処理**: 想定内のエラーはすべて `ApiError` を throw して返す。想定外のエラーは `onError` が 500 `INTERNAL_ERROR` として返し、中身はレスポンスに出さずに `console.error` でログに出す。
- **バインディング**: Worker のバインディング（vars、KV、R2、D1、AI、observability）は `wrangler.jsonc` で宣言する。コメントアウトした例が書いてある。追加したら `cf-typegen` を実行する。アプリは `new Hono<{ Bindings: Env }>()`（`Env` は `src/env.ts`）で型付けしているので、`c.env` からバインディングを使える。
- **ランタイム**: Node ではなく Workers ランタイム。Node の API を使うには `wrangler.jsonc` に `"compatibility_flags": ["nodejs_compat"]` が必要。`tsconfig.json` は `lib: ["ESNext"]` だけで DOM と Node の型は入れていない。`crypto.randomUUID()` などの Workers の型は、`types` に指定した `./worker-configuration.d.ts` から読み込む。
- **JSX**: `tsconfig.json` で `hono/jsx` を JSX ランタイムにしているので、`.tsx` で React なしに Hono の JSX で HTML を出せる。
- **ローカルのシークレット**: `wrangler.jsonc` の `vars` ではなく `.dev.vars`（gitignore 済み）に置く。
