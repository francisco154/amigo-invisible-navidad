-- Esquema D1 / SQLite para Amigo Invisible
CREATE TABLE IF NOT EXISTS draws (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  organizer_name TEXT NOT NULL DEFAULT '',
  participant_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS assignments (
  token_hash TEXT PRIMARY KEY,
  draw_id TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (draw_id) REFERENCES draws(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_draws_expires ON draws(expires_at);
CREATE INDEX IF NOT EXISTS idx_assignments_expires ON assignments(expires_at);
CREATE INDEX IF NOT EXISTS idx_assignments_draw ON assignments(draw_id);
