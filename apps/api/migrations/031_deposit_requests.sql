-- =========================================================
-- 031 — Dépôts : le crédit devient INSTRUISIBLE
-- ---------------------------------------------------------
-- Constat d'audit (2026-12-05) : `POST /api/deposit` créditait immédiatement
-- `parseInt(body.amount)` — AUCUNE preuve de paiement, AUCUNE borne,
-- AUCUNE idempotence. Mesuré : un compte de test est passé de 1 000 Ar à
-- 1,000001e+21 Ar en sept requêtes, puis a pu demander un retrait de
-- 500 000 Ar. Le même chemin existe en mode serverless (`api/index.js`).
--
-- Le retrait était déjà une DEMANDE instruite (migration 017). Le dépôt
-- suit désormais la même règle, et pour la même raison : tant qu'un
-- opérateur n'a pas constaté l'encaissement, l'argent n'existe pas.
--
--     pending ──approbation──> approved  (crédit au grand livre)
--        └────refus motivé───> rejected
--
-- Invariants portés par ce fichier :
--   1. `amount > 0` et bornes hautes appliquées par le code (500 .. 500 000).
--      La table refuse déjà le zéro et le négatif.
--   2. `idempotency_key` est UNIQUE par joueur : un client qui rejoue sa
--      requête (double clic, réseau instable) obtient la MÊME demande au lieu
--      d'un second crédit. C'est la clé que l'ancienne version n'avait pas.
--   3. `reference` (n° de transaction opérateur) est conservée quand elle est
--      fournie : c'est la pièce que l'administrateur rapproche du relevé.
--   4. Aucune ligne n'est supprimée. Un refus reste visible et explique au
--      joueur pourquoi son argent n'a pas été crédité.
-- =========================================================

CREATE TABLE IF NOT EXISTS deposit_requests (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL,
  amount          INTEGER NOT NULL CHECK (amount > 0),
  /* Opérateur annoncé par le joueur (MVola, Orange Money, Airtel Money…).
     Liste ÉDITORIALE, bornée par le code — comme pour les retraits. */
  method          TEXT    NOT NULL,
  /* Numéro de transaction opérateur, facultatif à la demande : l'administrateur
     peut aussi le saisir au moment de l'approbation. */
  reference       TEXT,
  status          TEXT    NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'approved', 'rejected')),
  reason          TEXT,
  idempotency_key TEXT,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  reviewed_by     INTEGER,
  reviewed_at     TEXT
);

/* Un rejeu de la même requête ne crée pas une seconde demande. Index PARTIEL :
   les demandes sans clé (clients historiques) restent possibles. */
CREATE UNIQUE INDEX IF NOT EXISTS idx_deposit_idem
  ON deposit_requests(user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

/* File d'attente du back-office : les demandes ouvertes, les plus anciennes
   d'abord. */
CREATE INDEX IF NOT EXISTS idx_deposit_status ON deposit_requests(status, created_at);

/* Historique du joueur + plafond quotidien. */
CREATE INDEX IF NOT EXISTS idx_deposit_user ON deposit_requests(user_id, status);
