# Déploiement en production — D-aôna (tout-Vercel + Supabase)

> État **réellement déployé** au 2026-12-07, vérifié par des sondes. Ce document
> décrit ce qui tourne, pas ce qui est prévu. Pour la procédure générale (deux
> modes, retour arrière), voir [RUNBOOK-DEPLOY.md](RUNBOOK-DEPLOY.md).

---

## 1. Ce qui est en ligne

| Élément | Valeur |
|---|---|
| Application | <https://d-aona-project-d-aona-server.vercel.app> |
| Politique de confidentialité | <https://d-aona-project-d-aona-server.vercel.app/privacy.html> |
| Projet Vercel | `d-aona-project-d-aona-server` (équipe `d-aona`) |
| Dépôt GitHub | `nyangolaandrianomenjanahary-byte/D-Aona-Project`, branche `main` |
| Projet Supabase | `d-aona` (organisation *Daona*), région `eu-west-1`, réf. `zwhilmodhcuwmwoeuhdh` |
| Mode | **B — tout-Vercel** : frontend statique + API serverless + Supabase Realtime |

Le backend n'est **pas** un processus Render/Railway : `api/index.js` sert à la
fois `/api/*` et le frontend (`public/`), et le temps réel passe par Supabase
Broadcast avec repli sur `/api/rt/poll`. Conséquence assumée : pas de WebSocket
persistant, donc pas d'état en mémoire — les sessions de jeu sont persistées en
base et réhydratées à chaque requête.

---

## 2. Variables d'environnement (Vercel)

À saisir dans *Settings → Environment Variables*, pour les trois cibles
(`production`, `preview`, `development`) :

| Variable | Nature | Rôle |
|---|---|---|
| `DATABASE_URL` | **secrète** | chaîne *Transaction pooler* Supabase (port **6543**) |
| `SUPABASE_URL` | publique | `https://<ref>.supabase.co` |
| `SUPABASE_ANON_KEY` | publique (par conception) | lue par le navigateur via `/api/config` |
| `SUPABASE_SERVICE_ROLE_KEY` | **secrète** | diffusion Realtime Broadcast côté serveur |
| `D_AONA_PUBLIC_API_URL` | publique | **vide** : même origine (l'API est servie par le projet) |

> `D_AONA_PUBLIC_API_URL` vide est *volontaire* : le build écrit `config.js`
> avec `apiUrl: ""`, et le client appelle `/api` sur son propre domaine. Le
> renseigner casserait l'appel en le pointant vers une autre origine.

Le pooler (port 6543) est le bon choix pour une fonction serverless : la
connexion directe (5432) épuise les connexions disponibles à chaque instance.

---

## 3. Base Supabase

### 3.1 Schéma

Le mode tout-Vercel applique `supabase/schema.sql` **au premier démarrage** (voir
`ensureSchema()` dans `api/_lib/db.js`). Le fichier est idempotent.

```bash
# application / remise à niveau depuis cette machine
npm run setup:supabase
```

> `ensureSchema()` ne rejoue **pas** le fichier si `users` et `rt_events`
> existent déjà. Une base créée avant un ajout de table ne le recevra donc pas :
> c'est pour cela qu'un script dédié existe pour les verrous de sécurité (§3.2),
> et que les migrations restent la référence pour le mode A.

### 3.2 Verrouillage RLS — **à vérifier après toute nouvelle table**

La clé `anon` est publique : elle part dans `/api/config`. Sans RLS, elle
suffirait à lire et écrire toutes les tables via `/rest/v1/…`.

```bash
npm run db:lockdown      # ENABLE + FORCE RLS sur chaque table publique, révoque anon/authenticated
```

Contrôle réel (doit répondre **401**, jamais `200 []`) :

```bash
curl "https://<ref>.supabase.co/rest/v1/users?select=id&limit=1" \
  -H "apikey: <ANON_KEY>"
```

Le rôle serveur (`postgres`) porte `bypassrls` : l'API continue de fonctionner.

---

## 4. Connexion sociale (Google)

Parcours : **OAuth 2.0 + PKCE chez Supabase**, puis **session maison**.

```
navigateur ──code_challenge (S256)──▶ Supabase /auth/v1/authorize ──▶ Google
    ▲                                                                    │
    └── ?code=… ──▶ POST /api/auth/oauth { code, codeVerifier } ◀─────────┘
                          │
                          └─▶ échange PKCE, profil vérifié, then
                              users + oauth_identities + session maison
```

Le `code_verifier` ne quitte pas l'onglet ; le jeton Supabase ne quitte pas le
serveur ; le navigateur ne reçoit que le jeton maison (`daona_token`).

### 4.1 Google Cloud (projet `d-aona`)

| Réglage | Valeur |
|---|---|
| Type de client OAuth | Application Web |
| Origine JavaScript autorisée | `https://d-aona-project-d-aona-server.vercel.app` |
| URI de redirection autorisé | `https://zwhilmodhcuwmwoeuhdh.supabase.co/auth/v1/callback` |
| État de publication | **En production** (scopes `email`, `profile` — non sensibles) |
| Branding | logo, page d'accueil, politique de confidentialité renseignés |

### 4.2 Supabase (Authentication)

| Réglage | Valeur |
|---|---|
| Provider Google | activé, client ID + secret du client « D-aona Web » |
| Site URL | `https://d-aona-project-d-aona-server.vercel.app` |
| Redirect URLs | `https://d-aona-project-d-aona-server.vercel.app/**`, `http://localhost:8080/**` |

### 4.3 Points qui cassent le parcours (rencontrés puis corrigés)

| Symptôme | Cause | Correctif |
|---|---|---|
| `invalid flow state, no valid flow state found` | `/auth/v1/authorize` appelé **sans** `flow_type=pkce` : GoTrue enregistre un flux implicite | ajouter `flow_type=pkce` |
| Retour sans session, aucune erreur | GoTrue **ne renvoie pas** `state` : un contrôle d'égalité strict rejetait tous les retours | n'exiger l'égalité que si `state` revient (la protection réelle est le PKCE) |
| `bad_oauth_state / OAuth state has expired` | consentement laissé ouvert trop longtemps (état PKCE à durée de vie courte) | relancer la connexion |
| Bouton « Facebook » visible et cliquable alors que le fournisseur est absent | `display:inline-flex` écrasait `[hidden]` | `[hidden] { display:none !important }` + état réel via `/api/config` |
| Compte social nommé « NyJoueur » | pseudo dérivé du **premier mot** du nom (« Ny » → trop court) | dériver du nom complet sans espaces, puis de l'email |

### 4.4 Facebook — **non activé**

L'application Meta existante est de type *Facebook Login for Business* ; elle
refuse le scope `email` (`Invalid Scopes: email`), donc Supabase ne peut pas
l'utiliser. Une application grand public a été créée mais son *App Secret* n'a
pas pu être récupéré (Meta exige le mot de passe du compte).

Tant que Facebook n'est pas configuré **dans Supabase**, le bouton n'apparaît
pas : `/api/config` renvoie `oauth: { google: true, facebook: false }` et le
client masque le bouton. Aucun clic ne mène à une erreur.

Pour l'activer plus tard :

1. Meta for Developers → application avec le cas d'usage **« Authentifier et
   demander des données avec Facebook Login »** (pas *…for Business*) ;
2. *Facebook Login → Settings* → **Valid OAuth Redirect URIs** =
   `https://<ref>.supabase.co/auth/v1/callback` → **Save Changes** ;
3. récupérer App ID + App Secret, les saisir dans Supabase → *Providers → Facebook* ;
4. renseigner politique de confidentialité, catégorie et icône, puis passer
   l'application en **Live**.

---

## 5. Vérifier un déploiement

```bash
# 1. Santé (doit renvoyer ok + mode vercel-supabase)
curl -s https://d-aona-project-d-aona-server.vercel.app/api/health

# 2. Configuration publique servie au navigateur
curl -s https://d-aona-project-d-aona-server.vercel.app/api/config

# 3. Fournisseurs réellement actifs
curl -s https://d-aona-project-d-aona-server.vercel.app/api/auth/providers
```

Côté navigateur, trois parcours à faire à la main après chaque livraison :

| # | Parcours | Attendu |
|---|---|---|
| 1 | Inscription pseudo + mot de passe | compte créé, Elo 1100, solde 1000 (verrouillé) |
| 2 | Connexion Google | retour sur l'accueil, pseudo dérivé du compte Google, avatar Google |
| 3 | Rechargement (F5) | session conservée, pas de retour au formulaire |

Un contrôle automatisé du backend (inscription, session, classement, temps réel,
déconnexion) a été passé sur ce déploiement : 20 vérifications, toutes vertes.

---

## 6. Limites connues

| Limite | Détail |
|---|---|
| WebSocket absent | temps réel = Supabase Broadcast + repli interrogation (1,2 s en jeu, 3,5 s hors jeu) |
| Durée d'une fonction | 30 s (`maxDuration` dans `vercel.json`) |
| Avatars / KYC | stockés en base (`user_avatars`, `kyc_cases.*_data`), pas dans Storage |
| Rôle administrateur | `admin_grants` amorcé avec les droits par défaut ; aucun compte n'est admin automatiquement |
| Projet Supabase *free* | mis en pause après inactivité prolongée : `/api/health` renvoie alors 500 |
