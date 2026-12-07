/* =========================================================
   D-aôna — Utilitaires HTTP : fichiers statiques (anti-traversée),
   corps borné, IP cliente, jetons Bearer, limitation de débit,
   réponses JSON.
   ========================================================= */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const Auth = require("./auth");

const ROOT = path.resolve(__dirname, "../web");

/* ---------- Static file serving ---------- */
const MIME = { ".html":"text/html",".css":"text/css",".js":"application/javascript",
  ".json":"application/json",".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",
  /* Le visuel du partenaire est un WebP (`assets/ad/`) : sans ce type déclaré,
     il partait en `application/octet-stream` et l'image ne s'affichait pas. */
  ".webp":"image/webp",".avif":"image/avif",
  ".svg":"image/svg+xml",".ico":"image/x-icon",".woff":"font/woff",".woff2":"font/woff2",".txt":"text/plain" };

/* ---------- Compression ----------
   Constat d'audit (2026-12-05) : 100 % du code partait EN CLAIR. `index.html`
   pèse 1 006 Ko ; en brotli il tombe à ~220 Ko (-78 %). Sur 3G malgache, c'est
   la différence entre 8 s et 2 s de premier affichage, et c'est de la data
   payée par le joueur. */
const COMPRESSIBLE = /^(text\/|application\/(javascript|json|xml)|image\/svg)/i;
const MIN_COMPRESS_BYTES = 1024;
const BROTLI_OPTS = {
  params: {
    /* Qualité 5 : ~10x plus rapide que 11 pour ~10 % de gain en moins. Le
       fichier est de toute façon mémorisé (voir `_cache`). */
    [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
    [zlib.constants.BROTLI_PARAM_SIZE_HINT]: 1 << 20,
  },
};

/* Cache des corps transformés (compressés), indexé par contenu.
   Sans lui, la page d'accueil serait recompressée à chaque visite — coût CPU
   inutile pour un fichier qui ne change qu'au déploiement. Borné à 64 entrées :
   au-delà, on vide (un déploiement remet le cache à zéro par la clé mtime). */
const _cache = new Map();
const CACHE_MAX = 64;
function cachedBody(key, make) {
  if (_cache.has(key)) {
    const v = _cache.get(key);
    _cache.delete(key); _cache.set(key, v);   // rafraîchit l'ordre (LRU simple)
    return v;
  }
  const v = make();
  if (_cache.size >= CACHE_MAX) _cache.delete(_cache.keys().next().value);
  _cache.set(key, v);
  return v;
}

function pickEncoding(req) {
  const accept = String(req.headers["accept-encoding"] || "").toLowerCase();
  if (accept.includes("br")) return "br";
  if (accept.includes("gzip")) return "gzip";
  return null;
}

function compress(buf, enc) {
  if (enc === "br") return zlib.brotliCompressSync(buf, BROTLI_OPTS);
  return zlib.gzipSync(buf, { level: 6 });
}

/* Politique de cache. Deux familles de fichiers doivent être relues à chaque
   visite : ceux qui changent à chaque déploiement (`index.html` embarque toute
   l'application, `config.js` porte la configuration) et les DONNÉES éditoriales
   (`assets/ad/pubs.json` — son propre README promet une modification visible
   sans redémarrage ; un cache d'un jour l'a contredit pendant les tests).
   Tout le reste (scripts de jeu, images, polices) peut vivre en cache un jour.
   L'ETag (mtime + taille) rend le rechargement quasi gratuit : 304 sans corps. */
function cacheHeadersFor(relPath) {
  const p = relPath.replace(/\\/g, "/");
  if (p === "/index.html" || p === "/config.js") return "no-cache";
  if (p.toLowerCase().endsWith(".json")) return "no-cache";
  return "public, max-age=86400, stale-while-revalidate=604800";
}

function serveStatic(req, res) {
  /* `decodeURIComponent` LÈVE sur une séquence invalide. Un simple `GET /%ZZ`
     tuait le processus avant toute authentification : une requête, aucun
     compte, tous les joueurs déconnectés (le serveur héberge aussi l'état des
     parties en mémoire). Le refus est donc local et explicite. */
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
  } catch (e) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Requête malformée");
    return;
  }
  if (urlPath === "/" || urlPath === "/index.html") urlPath = "/index.html";
  // Servir les uploads (avatars) depuis le dossier du serveur
  let filePath;
  if (urlPath.startsWith("/uploads/")) {
    filePath = path.normalize(path.join(__dirname, urlPath));
    if (!filePath.startsWith(path.join(__dirname, "uploads"))) { res.writeHead(403); res.end("Forbidden"); return; }
  } else {
    filePath = path.normalize(path.join(ROOT, urlPath));
    if (!filePath.startsWith(ROOT)) { res.writeHead(403); res.end("Forbidden"); return; }
  }
  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) { res.writeHead(404); res.end("Not found"); return; }
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME[ext] || "application/octet-stream";
    const etag = `W/"${stats.mtimeMs.toString(36)}-${stats.size.toString(36)}"`;

    const baseHeaders = {
      "Content-Type": type,
      "Cache-Control": cacheHeadersFor(urlPath),
      ETag: etag,
      "Last-Modified": stats.mtime.toUTCString(),
      "Access-Control-Allow-Origin": "*",
    };

    /* Revalidation : rien à envoyer, le client garde sa copie. C'est ce qui
       rend un F5 quasi gratuit (avant : `no-store` partout = 1 386 Ko
       retéléchargés à chaque visite). */
    const reqTag = req.headers["if-none-match"];
    if (reqTag && reqTag === etag) {
      res.writeHead(304, baseHeaders);
      res.end();
      return;
    }

    const encoding = COMPRESSIBLE.test(type) ? pickEncoding(req) : null;
    if (encoding) baseHeaders["Vary"] = "Accept-Encoding";

    fs.readFile(filePath, (e, data) => {
      if (e) { res.writeHead(500); res.end("Error"); return; }
      let body = data;
      if (encoding && data.length >= MIN_COMPRESS_BYTES) {
        const key = `${filePath}|${encoding}|${stats.mtimeMs}|${stats.size}`;
        body = cachedBody(key, () => compress(data, encoding));
        baseHeaders["Content-Encoding"] = encoding;
      }
      /* `Content-Length` explicite : tout partait en chunked, ce qui interdit
         à la fois la barre de progression et le recyclage de connexion. */
      baseHeaders["Content-Length"] = body.length;
      if (req.method === "HEAD") { res.writeHead(200, baseHeaders); res.end(); return; }
      res.writeHead(200, baseHeaders);
      res.end(body);
    });
  });
}

/* ---------- REST API ---------- */

/* Adresse réelle du client. Derrière le tunnel Cloudflare (ou tout autre
   proxy), le socket local n'est PAS le client : on lit alors l'en-tête
   transmis — mais UNIQUEMENT si l'exploitant l'autorise explicitement
   (D_AONA_TRUST_PROXY=1). Sans cette précaution, n'importe quel client
   pourrait annoncer une autre IP et contourner la limitation de débit. */
const TRUST_PROXY = process.env.D_AONA_TRUST_PROXY === "1";
function clientIp(req) {
  if (TRUST_PROXY) {
    const fwd = req.headers["cf-connecting-ip"] || String(req.headers["x-forwarded-for"] || "").split(",")[0];
    if (fwd && String(fwd).trim()) return String(fwd).trim().slice(0, 64);
  }
  return ((req.socket && req.socket.remoteAddress) || "inconnu").slice(0, 64);
}

function bearerToken(req) {
  const header = req.headers["authorization"];
  if (!header || !header.startsWith("Bearer ")) return null;
  const raw = header.slice(7).trim();
  return raw || null;
}

/* Résout l'en-tête Authorization en identifiant d'utilisateur, via la base.
   Renvoie null si la session est inconnue, expirée ou révoquée. */
function authMiddleware(req) {
  const raw = bearerToken(req);
  if (!raw) return null;
  const session = Auth.resolveSession(raw);
  return session ? session.userId : null;
}

/* Applique la limitation de débit des routes d'authentification.
   Renvoie true (et répond 429) si le quota de l'IP est épuisé. */
function isRateLimited(req, res) {
  const rl = Auth.rateLimit(clientIp(req));
  if (rl.allowed) return false;
  respond(res, { error: `Trop de tentatives — réessayez dans ${rl.retryAfter} s.` }, 429);
  return true;
}

/* Lecture du corps BORNÉE. Sans limite, un client peut envoyer un flux
   arbitrairement long : la concaténation grossit sans fin et épuise la
   mémoire du serveur — qui héberge aussi les parties en cours, un arrêt
   mémoire coupe donc tous les joueurs. */
function readBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve) => {
    let data = "";
    let size = 0;
    let ended = false;
    req.on("data", (chunk) => {
      if (ended) return;
      size += chunk.length;
      if (size > maxBytes) {
        ended = true;
        resolve({ __tooLarge: true });
        req.destroy();
        return;
      }
      data += chunk;
    });
    req.on("end", () => { if (!ended) { ended = true; try { resolve(JSON.parse(data)); } catch (e) { resolve({}); } } });
    req.on("error", () => { if (!ended) { ended = true; resolve({}); } });
  });
}
function respond(res, obj, code = 200) {
  /* `no-store` : une réponse d'API (classement, historique) ne doit jamais être
     servie depuis un cache navigateur ou proxy.
     `charset=utf-8` explicite : `application/json` sans charset est décodé en
     UTF-8 par les navigateurs (RFC 8259) mais PAS par la plupart des clients
     tiers (curl, PowerShell, scripts), qui affichaient « D-aÃ´na ».
     Compression : l'historique du portefeuille pesait 186 Ko de JSON NON
     compressé (premier poste réseau après l'HTML). `res.req` est disponible
     sur toute réponse HTTP de Node ; sans lui on ne peut pas négocier. */
  const body = Buffer.from(JSON.stringify(obj), "utf8");
  const enc = body.length > MIN_COMPRESS_BYTES && res.req ? pickEncoding(res.req) : null;
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Content-Length": body.length,
  };
  let payload = body;
  if (enc) {
    payload = compress(body, enc);
    headers["Content-Encoding"] = enc;
    headers["Vary"] = "Accept-Encoding";
    headers["Content-Length"] = payload.length;
  }
  res.writeHead(code, headers);
  res.end(payload);
}


module.exports = { serveStatic, clientIp, bearerToken, authMiddleware, isRateLimited, readBody, respond };
