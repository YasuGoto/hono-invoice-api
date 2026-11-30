// Worker の環境（バインディングと変数）。Hono アプリと queue の consumer の両方で使う。
// SIMULATE_* は .dev.vars でだけ設定する、ローカル確認用のフラグ（docs/spec.md「7. 承認イベント」）。
// cf-typegen は .dev.vars を読み込んで型に入れてしまうので、型の生成は .dev.vars がない状態で行い、
// フラグはここに省略可能な項目として書いておく。
export type Env = CloudflareBindings & {
  // "true" のとき、consumer の処理がわざと失敗する（DLQ の確認用）
  SIMULATE_CONSUMER_FAILURE?: string
  // "true" のとき、送る側が同じメッセージを 2 回送る（冪等性の確認用）
  SIMULATE_DUPLICATE_SEND?: string
}
