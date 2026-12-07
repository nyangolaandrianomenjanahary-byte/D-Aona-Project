-- 0003 — Matchmaking payant : la mise fait partie de la file et du match en attente.
-- Le socle Vercel/Supabase lit ces colonnes ; le backend local SQLite garde sa
-- file en mémoire et n'a pas besoin de migration.

ALTER TABLE matchmaking_queue
  ADD COLUMN IF NOT EXISTS wager INTEGER NOT NULL DEFAULT 0;

ALTER TABLE pending_matches
  ADD COLUMN IF NOT EXISTS wager INTEGER NOT NULL DEFAULT 0;

DROP INDEX IF EXISTS idx_mm_game_fmt;
CREATE INDEX IF NOT EXISTS idx_mm_game_fmt_wager
  ON matchmaking_queue(game, format, wager, created_at);