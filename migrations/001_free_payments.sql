-- تحويل جدول الدفعات من «دفعة واحدة لكل شهر» إلى «دفعات حرة بأي مبلغ»، مع الإبقاء على الدفعات السابقة
CREATE TABLE payments_new (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  paid_at      TEXT NOT NULL
);
INSERT INTO payments_new (id, owner_id, amount_cents, paid_at)
  SELECT lower(hex(randomblob(16))), owner_id, amount_cents, paid_at FROM payments WHERE amount_cents > 0;
DROP TABLE payments;
ALTER TABLE payments_new RENAME TO payments;
CREATE INDEX IF NOT EXISTS payments_owner ON payments (owner_id, paid_at);
