/* =========================================================
   D-aôna — Tests du système d'animation partagé
   ---------------------------------------------------------
   Vérifie la PARTIE PURE (`plan`) : déplacements, captures dans l'ordre,
   pose, annulation (transition inverse), apparitions et absence de
   chevauchement. `play` n'est pas exécuté ici (il dépend du DOM).

   Usage :  node fanorona-anim.test.js
   ========================================================= */
"use strict";

const A = require("./fanorona-anim.js");

let failures = 0;
function check(name, ok, detail) {
  if (!ok) failures++;
  console.log(`  ${ok ? "OK   " : "ECHEC"} ${name}${detail ? "   -> " + detail : ""}`);
}
function section(t) { console.log("\n=== " + t + " ==="); }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const cells = (n) => new Array(n).fill(0);

section("Déplacement");
{
  const before = cells(9); before[0] = 1;
  const after = cells(9); after[1] = 1;
  const p = A.plan(before, after, { from: 0, to: 1 }, { cols: 3 });
  check("un pion glisse de 0 vers 1", same(p.moved, [{ from: 0, to: 1, value: 1 }]));
  check("aucune capture", p.captured.length === 0);
  check("aucune apparition", p.appeared.length === 0);
}

section("Capture simple et ordre le long de la ligne");
{
  const before = [1, 0, 2];
  const after = [0, 1, 0];
  const p = A.plan(before, after, { from: 0, to: 1, cap: [2] }, { cols: 3 });
  check("le pion avance", same(p.moved, [{ from: 0, to: 1, value: 1 }]));
  check("le pion pris est signalé", same(p.captured, [2]));
}
{
  const before = [2, 2, 1, 0, 0, 0];
  const after = [0, 0, 0, 1, 0, 0];
  const p = A.plan(before, after, { from: 2, to: 3, cap: [0, 1] }, { cols: 3 });
  check("deux captures conservent l'ordre du moteur", same(p.captured, [0, 1]));
}
{
  /* Sans `cap`, les cases disparues restent dans l'ordre des indices. */
  const before = [2, 2, 1, 0, 0, 0];
  const after = [0, 0, 0, 1, 0, 0];
  const p = A.plan(before, after, { from: 2, to: 3 }, { cols: 3 });
  check("captures déduites sans `cap`", same(p.captured, [0, 1]));
}

section("Pose (Telo)");
{
  const before = cells(9);
  const after = cells(9); after[4] = 2;
  const p = A.plan(before, after, { type: "place", to: 4 }, { cols: 3 });
  check("le pion posé apparaît", same(p.appeared, [4]));
  check("aucun déplacement", p.moved.length === 0);
  check("aucune capture", p.captured.length === 0);
}

section("Annulation (transition inverse, sans coup connu)");
{
  const before = [0, 1, 0, 2, 0, 0, 0, 0, 0];
  const after = [1, 0, 0, 2, 0, 0, 0, 0, 0];
  const p = A.plan(before, after, null, { cols: 3 });
  check("le pion revient à sa case", same(p.moved, [{ from: 1, to: 0, value: 1 }]));
  check("rien n'est capturé", p.captured.length === 0);
}
{
  const before = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  const after = [1, 2, 0, 0, 0, 0, 0, 0, 0];
  const p = A.plan(before, after, null, { cols: 3 });
  check("un pion capturé réapparaît", same(p.appeared, [1]));
}
{
  const before = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  const after = cells(9);
  const p = A.plan(before, after, null, { cols: 3 });
  check("une pose annulée disparaît", same(p.captured, [0]));
  check("aucune apparition", p.appeared.length === 0);
}

section("Appariement au plus proche voisin");
{
  const before = [1, 0, 1, 0, 0, 0, 0, 0, 0];
  const after = [0, 1, 0, 1, 0, 0, 0, 0, 0];
  const p = A.plan(before, after, null, { cols: 3 });
  check("deux déplacements simultanés sont appariés", p.moved.length === 2,
    JSON.stringify(p.moved));
  check("aucune capture ni apparition parasite", p.captured.length === 0 && p.appeared.length === 0);
}

section("Contrats");
{
  const p = A.plan(cells(9), cells(9), null, { cols: 3 });
  check("état identique -> plan vide",
    p.moved.length === 0 && p.captured.length === 0 && p.appeared.length === 0);
  check("`play` sans hôte rend une promesse", A.play(null, {}) instanceof Promise);
  check("durées annoncées (260 / 200 ms)",
    A.MOVE_MS === 260 && A.CAP_MS === 200);
}

console.log(failures === 0
  ? "\nRESULTAT : TOUS LES TESTS PASSENT"
  : "\nRESULTAT : " + failures + " ECHEC(S)");
process.exit(failures === 0 ? 0 : 1);
