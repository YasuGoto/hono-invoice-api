-- 処理済みのイベント（docs/spec.md「7. 承認イベント」の冪等性）
-- consumer は処理の前に event_id を INSERT ... ON CONFLICT(event_id) DO NOTHING で登録し、
-- 登録できたときだけ処理する。処理に失敗したら行を消してから再試行する。
CREATE TABLE processed_events (
  event_id     TEXT PRIMARY KEY,  -- 例: invoice.approved:inv_xxx
  processed_at TEXT NOT NULL      -- 登録した日時（ISO 8601、UTC）
) STRICT;
