-- =========================================================
-- D-aôna — 0006 : identités sociales (Google / Facebook)
-- ---------------------------------------------------------
-- La connexion sociale passe par Supabase Auth (PKCE), puis le serveur ouvre
-- une session maison. Il lui faut donc une table de correspondance entre une
-- identité de fournisseur et un compte joueur.
--
--   provider          'google' | 'facebook'
--   provider_user_id  identifiant STABLE chez le fournisseur (identity.id)
--   user_id           compte D-aôna (plusieurs fournisseurs = même joueur)
--
-- Additif et idempotent : aucune colonne existante n'est touchée.
-- =========================================================

create table if not exists oauth_identities (
  id               bigint generated always as identity primary key,
  user_id          bigint not null,
  provider         text not null,
  provider_user_id text not null,
  email            text,
  display_name     text,
  avatar           text,
  created_at       timestamptz default now(),
  last_login_at    timestamptz,
  constraint fk_oauth_identities_user_id foreign key (user_id) references users (id) on delete CASCADE,
  constraint uq_oauth_identities_provider unique (provider, provider_user_id)
);

create index if not exists idx_oauth_identities_user_id on oauth_identities (user_id);

-- Le navigateur ne parle jamais à Postgres : refus par défaut, comme partout.
alter table oauth_identities enable row level security;
alter table oauth_identities force row level security;
