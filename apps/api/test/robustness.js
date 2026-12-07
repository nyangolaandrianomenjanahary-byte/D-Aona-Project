/* =========================================================
   D-aôna — Robustesse du serveur : une requête ne doit pas le tuer
   ---------------------------------------------------------
   Ce que cette suite existait pour attraper : `serveStatic()` appelait
   `decodeURIComponent(req.url)` SANS try/catch, avant toute authentification.
   Un seul `GET /%ZZ` levait `URIError: URI malformed` et arrêtait le processus
   (aucun `uncaughtException` dans apps/api). Toutes les parties en cours
   tombaient — elles vivent en mémoire, il n'y a pas de reprise.

   On vérifie ici trois choses, sur une instance jetable :
     1. les entrées hostiles (URL mal encodée, chemin traversant, corps
        illisible, trame WebSocket bricolée) sont REFUSÉES proprement ;
     2. le serveur est TOUJOURS VIVANT après chacune (sonde /healthz) ;
     3. il répond encore normalement (aucun état corrompu).

   Usage : node test/robustness.js   (ajouté à `npm test`)
   ========================================================= */
"use strict";

const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const WebSocket = require("ws");

const PORT = 8097;
const BASE = `http://127.0.0.1:${PORT}`;
const REAL_DB = path.join(__dirname, "..", "d-aona.db");

let checks = 0, failures = 0;
const failed = [];
function check(name, ok, detail = "") {
  checks++;
  if (!ok) { failures++; failed.push(name + (detail ? "  -> " + detail : "")); }
  console.log(`  ${ok ? "OK   " : "ECHEC"} ${name}${detail ? "   -> " + detail : ""}`);
}
function section(t) { console.log("\n=== " + t + " ==="); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tmpDir = null;
function snapshotDb() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "daona-robust-"));
  const dest = path.join(tmpDir, "d-aona.db");
  if (!fs.existsSync(REAL_DB)) {
    const r = spawnSync(process.execPath, ["-e", "require('./db')"], {
      cwd: path.join(__dirname, ".."),
      env: { ...process.env, D_AONA_DB_PATH: dest },
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error("base de test impossible : " + (r.stderr || "").slice(0, 300));
    return dest;
  }
  const src = new DatabaseSync(REAL_DB, { readOnly: true });
  src.exec(`VACUUM INTO '${dest.replace(/\\/g, "/").replace(/'/g, "''")}'`);
  src.close();
  return dest;
}

function startServer(dbPath) {
  return spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      D_AONA_PORT: String(PORT),
      D_AONA_DB_PATH: dbPath,
      D_AONA_AUTH_RATE_MAX: "400",
    },
    stdio: "ignore",
  });
}

async function waitServer(timeoutMs = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const r = await fetch(BASE + "/healthz"); if (r.ok) return true; } catch (e) {}
    await sleep(200);
  }
  throw new Error("le serveur de test n'a pas démarré sur le port " + PORT);
}

async function alive() {
  try {
    const r = await fetch(BASE + "/healthz");
    return r.status === 200 && (await r.json()).ok === true;
  } catch (e) { return false; }
}

/* Requête HTTP « brute » : `fetch` refuse de construire certaines URL
   invalides, on passe donc par le client bas niveau de node:http pour être
   certain d'envoyer EXACTEMENT le chemin hostile au serveur. */
function rawRequest(rawPath, { method = "GET", body = null, headers = {} } = {}) {
  const http = require("node:http");
  return new Promise((resolve) => {
    const req = http.request(
      { host: "127.0.0.1", port: PORT, method, path: rawPath, headers },
      (res) => {
        let data = "";
        res.on("data", (c) => { data += c; });
        res.on("end", () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.on("error", (e) => resolve({ status: 0, error: String(e && e.message) }));
    if (body) req.write(body);
    req.end();
  });
}

(async () => {
  let child = null;
  try {
    console.log("=== Robustesse — « une requête ne doit pas arrêter le serveur » ===");
    const dbPath = snapshotDb();
    child = startServer(dbPath);
    await waitServer();
    check("le serveur de test démarre", true);

    /* ---------- 1. URL mal encodée : le tueur identifié ---------- */
    section("1. Chemins mal encodés");
    for (const bad of ["/%ZZ", "/%E0%A4%A", "/static/%", "/%C3"]) {
      const r = await rawRequest(bad);
      check(`GET ${bad} est refusé (pas de crash)`, r.status === 400,
        `code ${r.status}${r.error ? " / " + r.error : ""}`);
      check(`GET ${bad} : le serveur est encore vivant`, await alive());
    }

    /* ---------- 2. Traversée de répertoire ---------- */
    section("2. Traversée de répertoire");
    const trav = await rawRequest("/..%2F..%2Fapps%2Fapi%2F.env");
    check("remontée encodée hors racine : refusée", trav.status === 403 || trav.status === 404, `code ${trav.status}`);
    const trav2 = await rawRequest("/assets/../../../apps/api/d-aona.db");
    check("remontée brute hors racine : refusée", trav2.status === 403 || trav2.status === 404, `code ${trav2.status}`);
    check("aucune fuite de .env dans la réponse",
      !/D_AONA_|PASSWORD|SECRET/i.test(trav.body || ""), (trav.body || "").slice(0, 60));
    check("le serveur est vivant après les traversées", await alive());

    /* ---------- 3. Corps illisible / trop gros ---------- */
    section("3. Corps de requête");
    const badJson = await rawRequest("/api/auth/login", {
      method: "POST", body: "{ceci n'est pas du json",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength("{ceci n'est pas du json") },
    });
    check("corps JSON invalide : réponse 4xx, pas de crash",
      badJson.status >= 400 && badJson.status < 500, `code ${badJson.status}`);
    check("le serveur est vivant après un corps illisible", await alive());

    /* ---------- 4. Trame WebSocket bricolée ---------- */
    section("4. WebSocket");
    const wsResult = await new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      let ws;
      try { ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { origin: BASE }); }
      catch (e) { return finish({ opened: false, error: String(e && e.message) }); }
      ws.on("open", () => {
        try { ws.send("{pas du json"); } catch (e) {}
        try { ws.send("[]"); } catch (e) {}
        setTimeout(() => finish({ opened: true }), 400);
      });
      ws.on("error", (e) => finish({ opened: false, error: String(e && e.message) }));
      setTimeout(() => finish({ opened: false, error: "timeout" }), 3000);
    });
    check("une trame WS illisible ne coupe pas la connexion", wsResult.opened === true,
      wsResult.error || "");
    check("le serveur est vivant après une trame WS illisible", await alive());

    /* ---------- 5. Routes inconnues ---------- */
    section("5. Routes inconnues");
    const unknown = await rawRequest("/api/route-qui-nexiste-pas");
    check("route inconnue : 404 ou 401, jamais 500", unknown.status === 404 || unknown.status === 401, `code ${unknown.status}`);
    const unknownStatic = await rawRequest("/fichier-inexistant.js");
    check("fichier statique inconnu : 404", unknownStatic.status === 404, `code ${unknownStatic.status}`);

    /* ---------- 6. Le serveur sert encore normalement ---------- */
    section("6. Service normal après les attaques");
    const home = await rawRequest("/");
    check("l'accueil est toujours servi", home.status === 200 && /<html/i.test(home.body), `code ${home.status}`);
    const cfg = await rawRequest("/api/config");
    check("/api/config répond toujours", cfg.status === 200, `code ${cfg.status}`);

    /* ---------- 7. Performance de transport (audit 2026-12-05) ---------- */
    section("7. Compression, cache et revalidation");
    const http = require("node:http");
    function head(rawPath, headers = {}) {
      return new Promise((resolve) => {
        const r = http.request({ host: "127.0.0.1", port: PORT, method: "GET", path: rawPath, headers },
          (res) => {
            let n = 0;
            res.on("data", (c) => { n += c.length; });
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, bytes: n }));
          });
        r.on("error", () => resolve({ status: 0, headers: {}, bytes: 0 }));
        r.end();
      });
    }
    const raw = await head("/");
    const br = await head("/", { "Accept-Encoding": "br" });
    const gz = await head("/", { "Accept-Encoding": "gzip" });
    check("l'accueil est compressé en brotli si le client l'accepte",
      br.headers["content-encoding"] === "br", String(br.headers["content-encoding"]));
    check("brotli divise le poids par 3 au moins",
      br.bytes > 0 && br.bytes < raw.bytes / 3, `${raw.bytes} -> ${br.bytes} octets`);
    check("gzip est proposé en repli", gz.headers["content-encoding"] === "gzip", String(gz.headers["content-encoding"]));
    check("Vary: Accept-Encoding (indispensable derrière un proxy)",
      /accept-encoding/i.test(String(br.headers["vary"] || "")), String(br.headers["vary"]));
    check("Content-Length est annoncé (plus de chunked)",
      Number(br.headers["content-length"]) > 0, String(br.headers["content-length"]));
    check("ETag et Last-Modified présents",
      !!br.headers.etag && !!br.headers["last-modified"],
      `${br.headers.etag} / ${br.headers["last-modified"]}`);
    check("la page n'est plus en no-store", !/no-store/.test(String(br.headers["cache-control"] || "")),
      String(br.headers["cache-control"]));
    const revalidated = await head("/", { "If-None-Match": br.headers.etag });
    check("revalidation : 304 sans corps", revalidated.status === 304 && revalidated.bytes === 0,
      `${revalidated.status}, ${revalidated.bytes} octets`);

  } finally {
    if (child) {
      const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch (e) {} }, 2000);
      child.once("exit", () => clearTimeout(t));
      try { child.kill(); } catch (e) {}
      await sleep(200);
    }
    if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {} }
  }

  console.log(`\nRESULTAT : ${failures === 0 ? "TOUS LES TESTS PASSENT" : failures + " ECHEC(S)"} (${checks - failures}/${checks})`);
  if (failures) {
    console.log("\nEchecs :");
    failed.forEach((f) => console.log("  - " + f));
  }
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => {
  console.error("ERREUR FATALE:", e);
  process.exit(1);
});
