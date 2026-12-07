-- =========================================================
-- D-aôna — 0007 : verrouillage RLS de TOUTES les tables publiques
-- ---------------------------------------------------------
-- 0002 et 0004 verrouillaient une LISTE de tables. Une liste se périme : les
-- tables ajoutées depuis (deposit_requests, matchmaking_queue,
-- pending_matches, rt_events, oauth_identities…) restaient lisibles avec la
-- clé `anon` publique via /rest/v1/….
--
-- Cette migration verrouille par BOUCLE, donc elle couvre aussi les tables
-- futures. `FORCE` n'empêche pas l'API de travailler : elle se connecte avec
-- le rôle `postgres`, qui porte `bypassrls`.
--
-- Aucune politique n'est créée : refus par défaut. Une politique ciblée
-- s'ajoutera le jour où le navigateur devra lire une table directement.
-- =========================================================

do $$
declare t record;
begin
  for t in
    select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'
  loop
    execute format('alter table public.%I enable row level security', t.relname);
    execute format('alter table public.%I force row level security', t.relname);
  end loop;
end $$;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
