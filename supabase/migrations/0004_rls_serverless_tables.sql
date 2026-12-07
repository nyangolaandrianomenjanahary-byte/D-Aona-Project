-- =========================================================
-- 0004 — RLS : les quatre tables du mode serverless
-- ---------------------------------------------------------
-- Constat d'audit (2026-12-05) : `0002_rls.sql` protège 31 tables sur 35.
-- Quatre tables du mode serverless (`api/index.js` + `supabase/schema.sql`)
-- restaient SANS Row Level Security alors que la politique annoncée est le
-- « refus par défaut » :
--
--     rt_events          flux temps réel — chat et notifications de TOUS les
--                        joueurs (user_id = 0 pour un broadcast global)
--     user_avatars       photo de profil, en base (base64)
--     matchmaking_queue  file d'attente : pseudo, Elo, mise
--     pending_matches    matchs en cours d'acceptation
--
-- La clé `anon` de Supabase est PUBLIQUE (elle voyage dans le bundle du
-- frontend) : sans RLS, n'importe qui pouvait lire le chat et les
-- notifications de tous les comptes avec un simple `select`.
--
-- Cause racine : `scripts/gen-db-model.js` listait les tables depuis SQLite,
-- qui ne connaît pas ces quatre-là. Le générateur est corrigé (PG_ONLY_TABLES)
-- pour que le trou ne se recrée pas au prochain `npm run db:model`.
--
-- Pourquoi `do $$ ... $$` : sur une base construite avec `0001_initial.sql`
-- seule (mode A, Render), ces tables n'existent pas — un `alter table`
-- inconditionnel ferait échouer la migration. Ici, on ne touche que ce qui
-- existe.
--
-- Aucune politique n'est créée : le backend se connecte avec un rôle
-- privilégié (service_role / postgres), qui traverse la RLS. La seule chose
-- interdite est l'accès direct `anon` / `authenticated`, qui est le but.
-- =========================================================

do $$ begin
  if to_regclass('public.rt_events') is not null then
    alter table rt_events enable row level security;
    alter table rt_events force row level security;
  end if;
end $$;

do $$ begin
  if to_regclass('public.user_avatars') is not null then
    alter table user_avatars enable row level security;
    alter table user_avatars force row level security;
  end if;
end $$;

do $$ begin
  if to_regclass('public.matchmaking_queue') is not null then
    alter table matchmaking_queue enable row level security;
    alter table matchmaking_queue force row level security;
  end if;
end $$;

do $$ begin
  if to_regclass('public.pending_matches') is not null then
    alter table pending_matches enable row level security;
    alter table pending_matches force row level security;
  end if;
end $$;
