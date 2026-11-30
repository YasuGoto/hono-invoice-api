-- invoices テーブルを STRICT にする。
-- STRICT でない INTEGER 列には小数（例: 12.5）が入ってしまうため、型を厳密にチェックさせる。
-- SQLite では既存テーブルを ALTER で STRICT にできないので、作り直す。
-- （D1 では BEGIN / COMMIT を書けない。このファイルは Wrangler がまとめて実行する）

-- ① 同じ列・制約で、STRICT の新しいテーブルを作る
CREATE TABLE invoices_new (
  id               TEXT    PRIMARY KEY,                -- inv_ + UUID v4
  client_name      TEXT    NOT NULL,
  amount           INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 999999999),
  status           TEXT    NOT NULL CHECK (status IN ('draft', 'approved', 'rejected')),
  rejection_reason TEXT,                               -- rejected のときだけ値が入る
  created_at       TEXT    NOT NULL,                   -- ISO 8601（UTC）
  updated_at       TEXT    NOT NULL,                   -- ISO 8601（UTC）
  decided_at       TEXT                                -- 承認・却下した日時。draft のときは NULL
) STRICT;

-- ② データを移す。
--    一覧の並び順（created_at DESC, rowid DESC）を変えないため、rowid もそのまま移す。
--    整数でない amount が残っていたら、ここで失敗して止まる。
INSERT INTO invoices_new
  (rowid, id, client_name, amount, status, rejection_reason, created_at, updated_at, decided_at)
SELECT
  rowid, id, client_name, amount, status, rejection_reason, created_at, updated_at, decided_at
FROM invoices;

-- ③ 古いテーブルを消す（インデックス idx_invoices_status_created_at も一緒に消える）
DROP TABLE invoices;

-- ④ 新しいテーブルの名前を invoices に変える
ALTER TABLE invoices_new RENAME TO invoices;

-- ⑤ ③で消えたインデックスを作り直す
CREATE INDEX idx_invoices_status_created_at ON invoices (status, created_at);
