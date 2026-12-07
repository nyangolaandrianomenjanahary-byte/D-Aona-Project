-- =========================================================
-- 0005 — Dépôts : demandes instruites (Postgres / mode serverless)
-- ---------------------------------------------------------
-- Miroir exact de `apps/api/migrations/031_deposit_requests.sql`.
-- Constat d'audit (2026-12-05) : `POST /api/deposit` créditait un montant
-- arbitraire sans preuve de paiement, y compris dans `api/index.js`.
-- Voir le commentaire de la migration SQLite pour les invariants complets.
--
-- `IF NOT EXISTS` partout : la table a pu être créée par `schema.sql` lors
-- d'un amorçage de base neuve (le mode serverless applique schema.sql, pas
-- la suite de migrations).
-- =========================================================

CREATE TABLE IF NOT EXISTS deposit_requests (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL,
  amount          INTEGER NOT NULL CHECK (amount > 0),
  method          TEXT NOT NULL,
  reference       TEXT,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reason          TEXT,
  idempotency_key TEXT,
  created_at      TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  reviewed_by     INTEGER,
  reviewed_at     TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_deposit_idem
  ON deposit_requests(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_deposit_status ON deposit_requests(status, created_at);
CREATE INDEX IF NOT EXISTS idx_deposit_user ON deposit_requests(user_id, status);

-- Refus par défaut : le navigateur ne lit jamais cette table (le back-office
-- passe par la connexion privilégiée du serveur). Sans RLS, la clé `anon`
-- publique lirait les montants et les références opérateur de tout le monde.
ALTER TABLE deposit_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE deposit_requests FORCE  ROW LEVEL SECURITY;
