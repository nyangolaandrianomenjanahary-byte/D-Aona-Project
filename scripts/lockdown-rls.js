/* =========================================================
   D-aôna — Verrouillage RLS du schéma public
   ---------------------------------------------------------
   `ensureSchema()` n'exécute `supabase/schema.sql` qu'à la CRÉATION de la
   base (il s'arrête dès que `users` et `rt_events` existent). Une base créée
   avant le bloc de verrouillage — ou une table ajoutée après — resterait donc
   lisible avec la clé `anon`, qui est publique par conception.

   Ce script applique le verrou à froid, autant de fois que nécessaire :
     ENABLE + FORCE ROW LEVEL SECURITY sur chaque table publique,
     révocation des droits de `anon` et `authenticated`.

   À lancer après toute migration ajoutant une table, et sur toute base
   existante qu'on reprend :
     npm run db:lockdown
   ========================================================= */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");

/* `.env.local` n'est jamais versionné : ce script lit l'environnement, et
   complète avec le fichier local quand il existe (usage depuis cette machine). */
const localEnv = path.resolve(__dirname, "..", ".env.local");
if (fs.existsSync(localEnv)) {
  for (const line of fs.readFileSync(localEnv, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

const url = (process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || process.env.POSTGRES_URL || "").trim();
if (!url) {
  console.error("[db:lockdown] DATABASE_URL manquante.");
  process.exit(1);
}

const SQL = `
DO $$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.relname);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t.relname);
  END LOOP;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
`;

(async () => {
  const client = new Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await client.connect();
  try {
    await client.query(SQL);
    const open = await client.query(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND (c.relrowsecurity = false OR c.relforcerowsecurity = false)
        ORDER BY c.relname`
    );
    const total = await client.query(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'`
    );
    console.log(`[db:lockdown] ${total.rows[0].n} table(s) publiques, ${open.rowCount} sans verrou complet.`);
    if (open.rowCount) console.log("  restantes :", open.rows.map((r) => r.relname).join(", "));
  } finally {
    await client.end();
  }
})().catch((err) => {
  console.error("[db:lockdown] Échec :", err.message);
  process.exit(1);
});
