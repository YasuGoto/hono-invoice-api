# 請求書承認API 仕様

## 概要
請求書を登録し、承認・却下する API。Hono で書いた Cloudflare Worker として動く。
保存先は D1（ローカル専用）。

---

## 1. データの型

### Invoice
| 項目 | 型 | 説明 |
|---|---|---|
| `id` | `string` | `inv_` + UUID（6章） |
| `clientName` | `string` | 取引先名 |
| `amount` | `number` | 金額（円、正の整数） |
| `status` | `'draft' \| 'approved' \| 'rejected'` | ステータス |
| `rejectionReason` | `string \| null` | 却下理由。`rejected` のときだけ値が入る |
| `createdAt` | `string` | 作成日時（ISO 8601、UTC） |
| `updatedAt` | `string` | 最終更新日時（ISO 8601、UTC） |
| `decidedAt` | `string \| null` | 承認・却下した日時。`draft` のときは `null` |

- 認証がまだないので「誰が承認したか」（`decidedBy`）は入れない。認証を入れるときに追加する。
- 通貨は円だけ。必要になったら `currency` を追加する。

## 2. エンドポイント一覧

| メソッド | パス | 入力 | 成功時の出力 |
|---|---|---|---|
| POST | `/invoices` | body `{ clientName, amount }` | 201 + Invoice（`status: draft`） |
| GET | `/invoices` | query `?status=draft\|approved\|rejected`（省略可） | 200 + `{ items: Invoice[] }`（作成日の新しい順） |
| GET | `/invoices/:id` | — | 200 + Invoice |
| PATCH | `/invoices/:id` | body `{ clientName?, amount? }`（1つ以上必須） | 200 + Invoice。`draft` のときだけ可 |
| POST | `/invoices/:id/approve` | body なし | 200 + Invoice（`approved`） |
| POST | `/invoices/:id/reject` | body `{ reason }` | 200 + Invoice（`rejected`） |
| POST | `/invoices/:id/reopen` | body なし | 200 + Invoice（`draft` に戻る） |

- 一覧の出力は配列そのものではなく `{ items: [...] }` で包む。後でページングの情報（`nextCursor` など）を足しても互換を崩さないため。
- 状態の変更は `PATCH { status }` ではなく、操作ごとのエンドポイント（`/approve` など）にする。こうすると「却下には理由が必須」といったルールを操作ごとに書け、権限も付けやすい。
- 削除は作らない（必要になったら `draft` だけ削除可にする）。

## 3. ステータスの変わり方

```
          approve
  draft ─────────► approved（確定。戻せない）
    │  ▲
    │  │ reopen
    │  │
    └──┴──► rejected
  reject
```

| 現在の状態 | approve | reject | reopen | PATCH（編集） |
|---|---|---|---|---|
| draft | → approved | → rejected | 409 | 可 |
| approved | 409 | 409 | 409 | 409 |
| rejected | 409 | 409 | → draft | 409 |

- **approved は最終状態**で、取り消しはできない。承認後に誤りが見つかったら、新しい請求書を作り直す運用にする。
- **rejected は reopen で draft に戻せる**。直して再申請する流れのため。戻すと `rejectionReason` と `decidedAt` は `null` にする（履歴は残さない。必要なら将来、履歴テーブルを作る）。
- 同じ操作を2回送った場合（approved に approve など）も 409 を返す。

## 4. 入力チェックのルール

入力チェックは **zod** で書く。body のスキーマは `z.strictObject` にする。

共通
- body が JSON として読めない → 400 `INVALID_JSON`
- body がオブジェクトでない → 400 `VALIDATION_ERROR`
- 型にない項目が送られてきたら → 400 `VALIDATION_ERROR`（`id`・`status`・`createdAt` を送られても黙って無視せず、誤りに気づけるようにする）

項目ごと
| 項目 | ルール |
|---|---|
| `clientName` | 文字列。前後の空白を除いて 1〜100 文字 |
| `amount` | 整数。1 以上 999,999,999 以下 |
| `reason`（reject） | 文字列。前後の空白を除いて 1〜500 文字。必須 |
| `status`（一覧の query） | `draft` / `approved` / `rejected` のどれか。それ以外は 400 |
| PATCH の body | `clientName` と `amount` の少なくとも1つが必要 |

- エラーが複数あるときは、最初の1件だけでなく全部を `details` にまとめて返す。

## 5. エラーの返し方

形式（全エラーで共通）
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "入力内容に誤りがあります",
    "details": [
      { "field": "amount", "message": "amount は 1 以上の整数にしてください" }
    ]
  }
}
```
- `code` はプログラムが判定に使う固定の英字。`message` は人が読む日本語。`details` はなくてもよい。

| HTTP | code | いつ |
|---|---|---|
| 400 | `INVALID_JSON` | body が JSON でない |
| 400 | `VALIDATION_ERROR` | 入力チェックに失敗 |
| 404 | `NOT_FOUND` | 指定した ID の請求書がない、または存在しないパス |
| 409 | `INVALID_STATUS_TRANSITION` | 今の状態ではその操作ができない（`details` に現在の status を入れる） |
| 500 | `INTERNAL_ERROR` | 想定外のエラー（中身は返さず、ログに出す） |

- Hono の `app.onError` と `app.notFound` で 404 と 500 もこの形式にそろえる。

## 6. ID の決め方

- 形式は **`inv_` + UUID v4**（例: `inv_3f2b...`）。サーバーが作り、クライアントからは指定させない。
- 連番にしない理由
  - Workers はインスタンスごとにメモリが分かれるため、連番は重複する
  - 連番だと件数が外から推測でき、ID を1つずつ変えて他の請求書を探されやすい
- `inv_` を付けると、ログや問い合わせで何の ID か一目で分かる。
- `crypto.randomUUID()` を使うには Workers の型が必要。そのため `npm run cf-typegen` で `worker-configuration.d.ts` を生成し、tsconfig から読み込む。
- D1 でも、この文字列 ID をそのまま主キーにしている。

## 7. 承認イベント（Queues）

請求書が承認されたら、Cloudflare Queues のキュー `invoice-events` に「承認された」というメッセージを送る。同じ Worker の consumer がそれを受け取って処理する（今はログを出すだけ）。D1 と同じく**ローカル専用**で、リモートのキューは作らない。

### いつ送るか
- `POST /invoices/:id/approve` で approved に更新できたあとに、1回送る。
- 404 や 409 で承認できなかったときは送らない。
- 送信に失敗しても、承認はもう確定しているので **200 を返す**（エラーはログに出す）。そのメッセージは失われる（既知の限界）。

### メッセージの形
zod のスキーマ（`src/messages.ts`）を、送る側と受け取る側の両方で使う。

| 項目 | 型 | 説明 |
|---|---|---|
| `type` | `'invoice.approved'` | メッセージの種類 |
| `eventId` | `string` | `invoice.approved:<invoiceId>`。冪等性のキー |
| `invoiceId` | `string` | `inv_` で始まる請求書の ID |
| `clientName` | `string` | 取引先名 |
| `amount` | `number` | 金額（整数） |
| `approvedAt` | `string` | 承認した日時（ISO 8601、UTC）。Invoice の `decidedAt` と同じ |

- **`eventId` の決め方**: 請求書は1回しか承認されない（approved は最終状態）ので、請求書の ID から決める。キューが振る `message.id` は送るたびに変わるので、冪等性のキーには使わない。
- **未知の項目**: API の body とは違い、無視する（`z.object`）。あとから項目を足しても、古い consumer が壊れないようにするため。

### 冪等性（同じメッセージを2回処理しない）
- 処理済みの `eventId` は、D1 の `processed_events` テーブルに記録する。
- **処理の前に登録する**: `INSERT ... ON CONFLICT(event_id) DO NOTHING` を実行し、登録できたときだけ処理する。
  - 登録できなかったときは、処理済み（または処理中）なので、何もせずに ack する。
  - 確認と登録が1回の SQL で済むので、同じメッセージが同時に届いても1回しか処理されない。
- **処理に失敗したら登録を消してから再試行する**: 消さないと、再試行のときに「処理済み」とみなされて飛ばされてしまうため。

### リトライとデッドレターキュー
- 処理に失敗したメッセージは、1秒おきに最大3回まで再試行する（最初の1回と合わせて計4回）。
- zod の検証に通らないメッセージも、失敗として同じように扱う。
- それでも失敗したメッセージは、デッドレターキュー `invoice-events-dlq` に移す。
- DLQ の consumer は、エラーとしてログを出して ack する。

### ローカルでの確認用フラグ
`.dev.vars`（gitignore 済み）にだけ設定する。`wrangler.jsonc` の `vars` には入れない。

| 変数 | `true` のとき |
|---|---|
| `SIMULATE_CONSUMER_FAILURE` | consumer の処理がわざと失敗する（DLQ の確認用） |
| `SIMULATE_DUPLICATE_SEND` | 送る側が同じメッセージを2回送る（冪等性の確認用） |

### 既知の限界
- 送信に失敗したメッセージは失われる。確実に送りたくなったら outbox パターンを検討する。
- 登録した直後に Worker ごと落ちると、`processed_events` に行が残ったままになり、再配信されたメッセージが飛ばされる。
- `processed_events` は増え続ける。古い行を消す仕組みはまだない。

---

## 実装ステップ
1. 準備：`zod` と `typescript` を追加し、Workers の型を入れる
2. 共通部分：エラー形式、`onError` / `notFound`、ID を `inv_` + UUID に変更
3. 登録・一覧・詳細：zod で入力チェック、一覧は `{ items }` と `status` で絞り込み
4. 編集：`PATCH /invoices/:id`
5. 承認・却下・差し戻し：`/approve`、`/reject`、`/reopen`

各ステップの最後に `npx tsc --noEmit` と `app.request()` で動作を確認する。
