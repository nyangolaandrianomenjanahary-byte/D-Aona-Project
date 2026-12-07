/* =========================================================
   D-aôna — Garde : tout appel de store doit exister
   ---------------------------------------------------------
   Un appel du type `User.touchLastSeen(id)` ne casse ni le chargement ni la
   syntaxe : il casse À L'EXÉCUTION, sur le chemin où il se trouve. C'est
   exactement ce qui est arrivé en production — `touchLastSeen` n'existait pas
   dans `api/_lib/stores.js`, et la première action temps réel de chaque joueur
   répondait 500 (`User.touchLastSeen is not a function`).

   Ce contrôle lit le code source des routes et compare chaque `<Store>.<méthode>(`
   aux méthodes réellement exportées par `api/_lib/stores.js`. Il tourne hors
   ligne, sans base : il ne peut pas être « vert » sur une base en panne.

     npm run verify:stores
   ========================================================= */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const LIB = path.join(ROOT, "api", "_lib");
const stores = require(path.join(LIB, "stores.js"));

const files = [path.join(ROOT, "api", "index.js")].concat(
  fs.readdirSync(LIB).filter((f) => f.endsWith(".js")).map((f) => path.join(LIB, f))
);

const missing = new Map();
/* On ne retient qu'un identifiant qui commence par une majuscule ET qui
   correspond à un store réellement exporté : `URL.origin`, `JSON.parse`… ne
   sont donc jamais pris pour des stores. */
const CALL = /\b([A-Z][A-Za-z]*)\.([a-zA-Z_][A-Za-z0-9_]*)\s*\(/g;

for (const file of files) {
  const src = fs.readFileSync(file, "utf8");
  let m;
  CALL.lastIndex = 0;
  while ((m = CALL.exec(src))) {
    const store = stores[m[1]];
    if (!store || typeof store !== "object") continue;
    if (typeof store[m[2]] !== "function") {
      const key = `${m[1]}.${m[2]}`;
      if (!missing.has(key)) missing.set(key, new Set());
      missing.get(key).add(path.relative(ROOT, file));
    }
  }
}

if (!missing.size) {
  console.log(`[verify:stores] OK — ${files.length} fichier(s) inspecté(s), aucun appel orphelin.`);
  process.exit(0);
}

console.error("[verify:stores] ÉCHEC — appels sans définition dans api/_lib/stores.js :");
for (const [key, where] of missing) {
  console.error(`  ${key}   (${[...where].join(", ")})`);
}
process.exit(1);
