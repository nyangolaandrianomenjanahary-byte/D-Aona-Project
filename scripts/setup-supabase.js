"use strict";

/* Applique `supabase/schema.sql` puis amorce les droits d'administration.
   Utilisable en local ET en CI : `DATABASE_URL` (ou SUPABASE_DB_URL /
   POSTGRES_URL) suffit. Idempotent — le schéma est écrit en `IF NOT EXISTS`. */

const { ensureSchema, getDbUrl, getPool } = require("../api/_lib/db");

async function main() {
  if (!getDbUrl()) {
    console.error("[setup:supabase] Erreur : définissez DATABASE_URL (ou SUPABASE_DB_URL / POSTGRES_URL).");
    process.exit(1);
  }
  console.log("[setup:supabase] Application de supabase/schema.sql et initialisation des droits admin...");
  await ensureSchema();
  console.log("[setup:supabase] Base Supabase prête.");
  await getPool().end();
}

main().catch((err) => {
  console.error("[setup:supabase] Échec :", err);
  process.exit(1);
});
