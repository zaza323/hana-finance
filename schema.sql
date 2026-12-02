-- قاعدة بيانات نظام التمويل (Cloudflare D1 / SQLite)
-- المبالغ مخزنة بالهللات/السنتات (أعداد صحيحة) لتجنب أخطاء الكسور العشرية

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('partner', 'investor')),
  sort_order    INTEGER NOT NULL DEFAULT 0,
  pw_salt       TEXT NOT NULL,
  pw_hash       TEXT NOT NULL,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- قواعد الحساب القابلة للتعديل
CREATE TABLE IF NOT EXISTS settings (
  id                 INTEGER PRIMARY KEY CHECK (id = 1),
  share_rate         REAL NOT NULL DEFAULT 0.15,
  zero_share_on_loss INTEGER NOT NULL DEFAULT 1
);
INSERT OR IGNORE INTO settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS transactions (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  tx_date      TEXT NOT NULL,
  party_name   TEXT,
  description  TEXT,
  notes        TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tx_owner_date ON transactions (owner_id, tx_date);

-- دفعات لهناء: أي مبلغ في أي وقت، تُخصم من رصيدها المستحق
CREATE TABLE IF NOT EXISTS payments (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  paid_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_owner ON payments (owner_id, paid_at);
