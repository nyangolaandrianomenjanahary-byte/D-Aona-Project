/* =========================================================
   D-aôna (Vercel + Supabase) — Connexion sociale (Google / Facebook)
   ---------------------------------------------------------
   Le parcours est un vrai OAuth 2.0 + PKCE, pas un décor :

     1. le navigateur fabrique un `code_verifier`, n'envoie que son empreinte
        (`code_challenge`, S256) à Supabase et garde le secret chez lui ;
     2. Supabase renvoie un `code` sur l'URL de retour ;
     3. le SERVEUR échange ce code (PKCE) contre une session Supabase, lit
        l'identité VÉRIFIÉE par le fournisseur, puis ouvre une session maison
        (`sessions`, même jeton que la connexion par mot de passe) ;
     4. le navigateur ne reçoit QUE ce jeton maison : aucun jeton Supabase,
        aucune clé de service ne quitte le serveur.

   Les fournisseurs (Google, Facebook) se configurent DANS SUPABASE : ce
   fichier ne détient aucun secret de fournisseur, seulement l'URL du projet
   et la clé `anon` — publique par conception.
   ========================================================= */
"use strict";

const crypto = require("node:crypto");
const { query, one, tx } = require("./db");
const { realtimeConfig } = require("./realtime");
const Auth = require("./auth");
const { User } = require("./stores");

const ALLOWED_PROVIDERS = new Set(["google", "facebook"]);
/* Un `code` Supabase est opaque ; on borne seulement sa forme pour éviter
   d'envoyer n'importe quoi à l'API Auth. Un `code_verifier` PKCE fait 43 à 128
   caractères de l'alphabet non réservé (RFC 7636 §4.1). */
const CODE_RE = /^[A-Za-z0-9._~+/=-]{8,512}$/;
const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

function authConfig() {
  const rt = realtimeConfig();
  return { url: rt.url, anonKey: rt.anonKey, enabled: !!(rt.url && rt.anonKey) };
}

function providers() {
  return { enabled: authConfig().enabled, google: authConfig().enabled, facebook: authConfig().enabled };
}

/* Quels fournisseurs sont RÉELLEMENT activés dans le projet Supabase ?
   `GET /auth/v1/settings` est public et fait autorité : c'est lui qui dit si
   un client Google/Facebook a été configuré. Sans cela, le frontend afficherait
   un bouton Facebook sur un déploiement où Facebook n'est pas branché — et le
   joueur cliquerait pour rien. En cas d'échec réseau, on ne promet rien. */
async function enabledProviders() {
  const cfg = authConfig();
  if (!cfg.enabled) return { google: false, facebook: false };
  try {
    const res = await fetch(`${cfg.url}/auth/v1/settings`, {
      headers: { apikey: cfg.anonKey },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { google: false, facebook: false };
    const body = await res.json();
    const ext = (body && body.external) || {};
    return { google: ext.google === true, facebook: ext.facebook === true };
  } catch (_) {
    return { google: false, facebook: false };
  }
}

/* Échange PKCE auprès de Supabase Auth. C'est le SEUL appel où la clé `anon`
   sert : elle identifie le projet, elle n'autorise aucune lecture en base. */
async function exchangeCode({ code, codeVerifier }) {
  const cfg = authConfig();
  if (!cfg.enabled) {
    return { ok: false, status: 503, code: "OAUTH_NON_CONFIGURE", error: "Connexion sociale non configurée sur ce déploiement." };
  }
  const res = await fetch(`${cfg.url}/auth/v1/token?grant_type=pkce`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: cfg.anonKey },
    body: JSON.stringify({ auth_code: code, code_verifier: codeVerifier }),
  });
  let payload = null;
  try { payload = await res.json(); } catch (_) { payload = null; }
  if (!res.ok || !payload || !payload.access_token) {
    const detail = payload && (payload.error_description || payload.msg || payload.error);
    return {
      ok: false, status: 401, code: "OAUTH_ECHANGE_REFUSE",
      error: "La connexion sociale a été refusée ou a expiré — réessayez.",
      detail: detail ? String(detail).slice(0, 200) : null,
    };
  }
  return { ok: true, session: payload };
}

/* Identité vérifiée : on relit le profil avec le jeton d'accès plutôt que de
   faire confiance au corps de la réponse d'échange (défense en profondeur). */
async function fetchProfile(accessToken) {
  const cfg = authConfig();
  const res = await fetch(`${cfg.url}/auth/v1/user`, {
    headers: { apikey: cfg.anonKey, Authorization: `Bearer ${accessToken}` },
  });
  let user = null;
  try { user = await res.json(); } catch (_) { user = null; }
  if (!res.ok || !user || !user.id) return null;
  return user;
}

function identityOf(sbUser, requestedProvider) {
  const ids = Array.isArray(sbUser.identities) ? sbUser.identities : [];
  const known = ids.filter((i) => i && ALLOWED_PROVIDERS.has(i.provider));
  const primary = known.find((i) => i.provider === requestedProvider) || known[0] || null;
  const meta = sbUser.user_metadata || {};
  const appMeta = sbUser.app_metadata || {};
  const provider = (primary && primary.provider) || appMeta.provider || requestedProvider || "supabase";
  /* `identity.id` est l'identifiant STABLE du fournisseur ; `user.id` change
     si Supabase doit recréer le compte. On préfère le premier. */
  const providerUserId = String((primary && primary.id) || sbUser.id);
  return {
    provider,
    providerUserId,
    email: (sbUser.email || (primary && primary.identity_data && primary.identity_data.email) || "").toLowerCase() || null,
    displayName: meta.full_name || meta.name || meta.user_name || meta.preferred_username || null,
    avatar: meta.avatar_url || meta.picture || null,
  };
}

/* Un pseudo lisible dérivé du compte du fournisseur, borné à la règle du site
   (3 à 14 caractères, lettres/chiffres/._-).

   Ordre de préférence — c'est ce qui rend un compte Google RECONNAISSABLE :
     1. le nom affiché, espaces retirés (« Ny angola ANDRIANOMENJANAHARY » ->
        « NyangolaANDRIANOMENJANAHARY », tronqué à 12) ;
     2. à défaut, la partie locale de l'adresse e-mail.
   L'ancienne version ne prenait que le PREMIER mot du nom : « Ny » ne faisait
   que deux caractères, et tout compte Google s'appelait donc « NyJoueur ». */
function pseudoBase(displayName, email) {
  const strip = (s) => String(s || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9_.\-]/g, "");

  const fromName = strip(displayName).slice(0, 12);
  if (fromName.length >= 3) return fromName;

  const fromEmail = strip(String(email || "").split("@")[0]).slice(0, 12);
  if (fromEmail.length >= 3) return fromEmail;

  const fallback = strip(String(email || "").split("@")[0] || displayName || "");
  return (fallback + "Joueur").slice(0, 12);
}

async function uniquePseudo(base) {
  for (let i = 0; i < 50; i++) {
    const cand = i === 0 ? base : `${base.slice(0, 9)}_${i + 1}`;
    const taken = await one("SELECT 1 AS x FROM users WHERE lower(pseudo) = lower($1) LIMIT 1", [cand]);
    if (!taken) return cand.slice(0, 14);
  }
  return `${base.slice(0, 8)}_${crypto.randomBytes(3).toString("hex")}`.slice(0, 14);
}

async function linkIdentity(exec, userId, ident) {
  await exec.query(
    `INSERT INTO oauth_identities (user_id, provider, provider_user_id, email, display_name, avatar, last_login_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (provider, provider_user_id) DO UPDATE
       SET user_id = EXCLUDED.user_id, email = EXCLUDED.email,
           display_name = EXCLUDED.display_name, avatar = EXCLUDED.avatar,
           last_login_at = EXCLUDED.last_login_at`,
    [userId, ident.provider, ident.providerUserId, ident.email, ident.displayName, ident.avatar, new Date().toISOString()]
  );
}

/* Résout l'utilisateur D-aôna derrière une identité sociale :
     1. identité déjà connue  -> c'est elle qui fait foi ;
     2. sinon email identique -> rattachement au compte existant ;
     3. sinon                 -> compte neuf, mêmes valeurs par défaut que
                                 l'inscription par mot de passe.
   Le pseudo n'est JAMAIS deviné à partir du seul identifiant technique : il
   faut un nom ou un email, sinon on génère `Joueur` + suffixe. */
async function resolveUser(ident, { ip = null, userAgent = null } = {}) {
  const known = await one(
    "SELECT user_id FROM oauth_identities WHERE provider = $1 AND provider_user_id = $2 LIMIT 1",
    [ident.provider, ident.providerUserId]
  );
  if (known) {
    await linkIdentity({ query }, known.user_id, ident);
    await query("UPDATE users SET last_seen = $1 WHERE id = $2", [new Date().toISOString(), known.user_id]);
    return { userId: known.user_id, created: false };
  }

  if (ident.email) {
    const byEmail = await one(
      "SELECT id FROM users WHERE email IS NOT NULL AND email <> '' AND lower(email) = lower($1) LIMIT 1",
      [ident.email]
    );
    if (byEmail) {
      await linkIdentity({ query }, byEmail.id, ident);
      await query("UPDATE users SET last_seen = $1 WHERE id = $2", [new Date().toISOString(), byEmail.id]);
      return { userId: byEmail.id, created: false, linked: true };
    }
  }

  const pseudo = await uniquePseudo(pseudoBase(ident.displayName, ident.email));
  const userId = await tx(async (c) => {
    const uid = await Auth.createUserRow(c, {
      pseudo,
      email: ident.email,
      province: null,
      passwordHash: null,   /* compte sans mot de passe local : c'est voulu */
      algo: null,
    });
    await linkIdentity(c, uid, ident);
    if (ident.avatar) {
      await c.query("UPDATE users SET avatar = $1 WHERE id = $2", [String(ident.avatar).slice(0, 300), uid]);
    }
    return uid;
  });
  await Auth.audit({ event: "register_oauth", userId, pseudo, ip, userAgent, detail: ident.provider });
  return { userId, created: true };
}

/* Point d'entrée de la route /api/auth/oauth. */
async function login({ code, codeVerifier, provider = null, userAgent = null, ip = null }) {
  if (typeof code !== "string" || !CODE_RE.test(code)) {
    return { ok: false, status: 400, code: "CODE_INVALIDE", error: "Code d'autorisation invalide." };
  }
  if (typeof codeVerifier !== "string" || !VERIFIER_RE.test(codeVerifier)) {
    return { ok: false, status: 400, code: "VERIFIER_INVALIDE", error: "Vérificateur PKCE invalide ou expiré — relancez la connexion." };
  }
  const ex = await exchangeCode({ code, codeVerifier });
  if (!ex.ok) return ex;

  const sbUser = await fetchProfile(ex.session.access_token);
  if (!sbUser) {
    return { ok: false, status: 401, code: "PROFIL_ILLISIBLE", error: "Impossible de lire le profil social." };
  }

  const ident = identityOf(sbUser, provider);
  if (!ALLOWED_PROVIDERS.has(ident.provider)) {
    return { ok: false, status: 403, code: "FOURNISSEUR_REFUSE", error: "Fournisseur de connexion non autorisé." };
  }

  let resolved;
  try {
    resolved = await resolveUser(ident, { ip, userAgent });
  } catch (err) {
    /* Course entre deux onglets : l'index unique (provider, provider_user_id)
       a tranché. On relit l'identité, c'est elle qui gagne. */
    const again = await one(
      "SELECT user_id FROM oauth_identities WHERE provider = $1 AND provider_user_id = $2 LIMIT 1",
      [ident.provider, ident.providerUserId]
    );
    if (!again) throw err;
    resolved = { userId: again.user_id, created: false };
  }

  const user = await User.getById(resolved.userId);
  if (!user) return { ok: false, status: 404, code: "COMPTE_INTROUVABLE", error: "Compte introuvable." };

  const session = await Auth.createSession(user.id, { userAgent, ip });
  await Auth.audit({ event: "login_oauth", userId: user.id, pseudo: user.pseudo, sessionId: session.sessionId, ip, userAgent, detail: ident.provider });
  return {
    ok: true,
    token: session.token,
    expiresAt: session.expiresAt,
    user: await User.getById(user.id),
    newUser: !!resolved.created,
    provider: ident.provider,
  };
}

module.exports = { providers, enabledProviders, login, identityOf, authConfig };
