/* =========================================================
   D-aôna — Contrôle syntaxique du JavaScript inline du frontend
   ---------------------------------------------------------
   `apps/web/index.html` est un mono-fichier : les blocs <script> sans `src`
   (thème, onglets, application complète) ne sont pas couverts par
   `node --check fichier.js`. Ce contrôle les compile avec `vm.Script` — sans
   les exécuter — pour que la CI attrape une erreur de syntaxe avant Vercel.

   Usage : node scripts/check-web-syntax.js
   ========================================================= */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const HTML = path.join(ROOT, "apps", "web", "index.html");
const html = fs.readFileSync(HTML, "utf8");
const blocks = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)]
  .filter((m) => !/\bsrc\s*=/.test(m[1]));

let failed = 0;
let chars = 0;
blocks.forEach((m, i) => {
  const code = m[2];
  chars += code.length;
  try {
    new vm.Script(code, { filename: `apps/web/index.html#inline-script-${i + 1}` });
  } catch (e) {
    failed++;
    console.error(`ECHEC script inline #${i + 1} : ${e.message}`);
  }
});

if (failed) {
  console.error(`${failed} bloc(s) <script> inline invalide(s).`);
  process.exitCode = 1;
} else {
  console.log(`OK  ${blocks.length} bloc(s) <script> inline valides (${chars} caractères).`);
}
