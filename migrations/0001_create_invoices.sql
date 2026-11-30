-- 請求書（docs/spec.md「1. データの型」の Invoice）
-- 列名は snake_case。API の camelCase との変換はアプリ側で行う。
CREATE TABLE invoices (
  id               TEXT    PRIMARY KEY,                -- inv_ + UUID v4
  client_name      TEXT    NOT NULL,
  amount           INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 999999999),
  status           TEXT    NOT NULL CHECK (status IN ('draft', 'approved', 'rejected')),
  rejection_reason TEXT,                               -- rejected のときだけ値が入る
  created_at       TEXT    NOT NULL,                   -- ISO 8601（UTC）
  updated_at       TEXT    NOT NULL,                   -- ISO 8601（UTC）
  decided_at       TEXT                                -- 承認・却下した日時。draft のときは NULL
);

-- GET /invoices（status で絞り込み、作成日の新しい順）用
CREATE INDEX idx_invoices_status_created_at ON invoices (status, created_at);
