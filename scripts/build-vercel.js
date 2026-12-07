"use strict";

const fs = require("fs");
const path = require("path");

const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
/* Le frontend livré est `apps/web/` (mono-fichier index.html + assets).
   L'ancien chemin `D-aona/d-aona-web` n'existe plus : le build échouait
   AVANT de produire `public/`, donc tout déploiement Vercel sortait en
   erreur. `api/index.js` cherche aussi `../apps/web`, le repli reste donc
   correct même si `public/` manquait. */
const SRC = path.join(ROOT, "apps", "web");
const OUT = path.join(ROOT, "public");

if (!fs.existsSync(SRC)) {
  console.error("[build-vercel] Source introuvable :", SRC);
  process.exit(1);
}

/* `apps/web/config.js` porte la seule configuration lue par le navigateur.
   On le régénère à chaque build depuis l'environnement Vercel, sinon une
   valeur oubliée dans le fichier versionné piloterait la production. */
const genConfig = spawnSync(process.execPath, [path.join(__dirname, "gen-web-config.js")], {
  stdio: "inherit",
  env: process.env,
});
if (genConfig.status !== 0) {
  console.error("[build-vercel] Échec de la génération de apps/web/config.js");
  process.exit(genConfig.status || 1);
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

let copied = 0;
function copyTree(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === ".DS_Store" || entry.name === "README.md") continue;
    const s = path.join(srcDir, entry.name);
    const d = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTree(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
      copied++;
    }
  }
}

copyTree(SRC, OUT);
console.log(`[build-vercel] ${copied} fichier(s) copié(s) vers ${path.relative(ROOT, OUT)}/`);
