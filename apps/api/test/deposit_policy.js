/* =========================================================
   D-aôna — Politique de DÉPÔT : l'argent n'entre pas sur déclaration
   ---------------------------------------------------------
   Ce que cette suite existe pour attraper (audit 2026-12-05) :

     POST /api/deposit  { amount: 777777 }   →  Wallet.credit(...)  immédiat

   Aucune preuve de paiement, aucune borne, aucune idempotence. Mesuré sur un
   compte de test : 1 000 Ar → 1,000001e+21 Ar en sept requêtes, puis retrait
   de 500 000 Ar accepté. Le dépôt est désormais une DEMANDE instruite par un
   administrateur (miroir des retraits, migration 017).

   Ces tests tournent EN PROCESSUS sur une base jetable : ils vérifient
   l'invariant comptable (aucun crédit sans approbation, un seul crédit) sans
   dépendre d'un serveur ni d'un compte administrateur.

   Usage : node test/deposit_policy.js   (ajouté à `npm test`)
   ========================================================= */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/* La base doit être choisie AVANT le premier require de db/ : le module ouvre
   la connexion et applique le schéma + les migrations à l'import. */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "daona-deposit-"));
process.env.D_AONA_DB_PATH = path.join(tmpDir, "d-aona.db");
delete process.env.D_AONA_DEPOSIT_AUTOCONFIRM;   // on teste le VRAI chemin

let checks = 0, failures = 0;
const failed = [];
function check(name, ok, detail = "") {
  checks++;
  if (!ok) { failures++; failed.push(name + (detail ? "  -> " + detail : "")); }
  console.log(`  ${ok ? "OK   " : "ECHEC"} ${name}${detail ? "   -> " + detail : ""}`);
}
function section(t) { console.log("\n=== " + t + " ==="); }

const { db, Wallet } = require("../db");
const Finance = require("../admin/store.finance");

function newUser(pseudo) {
  const info = db.prepare("INSERT INTO users (pseudo, elo, balance, bonus_lock) VALUES (?, 1100, 0, 0)").run(pseudo);
  return info.lastInsertRowid;
}
const balanceOf = (id) => db.prepare("SELECT balance FROM users WHERE id = ?").get(id).balance;
const bonusLockOf = (id) => db.prepare("SELECT bonus_lock FROM users WHERE id = ?").get(id).bonus_lock;
const depositsOf = (id) => db.prepare("SELECT * FROM deposit_requests WHERE user_id = ? ORDER BY id").all(id);

try {
  console.log("=== Politique de dépôt — « pas d'argent sans preuve » ===");

  /* ---------- 1. Un dépôt ne crédite RIEN ---------- */
  section("1. Une demande ne crédite rien");
  const u1 = newUser("DepTest1");
  const r1 = Finance.createDeposit(u1, { amount: 10000, operator: "MVola" });
  check("la demande est acceptée", r1.ok === true, JSON.stringify(r1).slice(0, 120));
  check("elle est en attente (pending)", r1.request && r1.request.status === "pending", r1.request && r1.request.status);
  check("aucun crédit n'a eu lieu", balanceOf(u1) === 0, "solde " + balanceOf(u1));
  check("aucune transaction au grand livre",
    db.prepare("SELECT COUNT(*) c FROM transactions WHERE user_id = ?").get(u1).c === 0);
  check("le montant est conservé intact", r1.request.amount === 10000);

  /* ---------- 2. Bornes et types ---------- */
  section("2. Montants refusés");
  const cases = [
    ["0", 0], ["négatif", -5000], ["texte", "abc"], ["scientifique", "1e15"],
    ["trop grand", 999999999], ["trop petit", 100], ["décimal", 1500.5],
    ["exponentiel", "1e21"],
  ];
  for (const [label, amount] of cases) {
    const r = Finance.createDeposit(u1, { amount });
    check(`montant ${label} refusé`,
      !r.ok && r.code === "MONTANT_INVALIDE",
      (r.code || "accepté") + " / " + JSON.stringify(r.request && r.request.amount));
  }
  check("aucune demande parasite créée", depositsOf(u1).length === 1, String(depositsOf(u1).length));
  check("le solde reste à zéro", balanceOf(u1) === 0, "solde " + balanceOf(u1));

  /* ---------- 3. Idempotence ---------- */
  section("3. Idempotence");
  const u2 = newUser("DepTest2");
  const key = "cli-" + Date.now();
  const a = Finance.createDeposit(u2, { amount: 5000, idempotencyKey: key });
  const b = Finance.createDeposit(u2, { amount: 5000, idempotencyKey: key });
  check("le rejeu rend la MÊME demande", a.ok && b.ok && a.request.id === b.request.id,
    `${a.request && a.request.id} / ${b.request && b.request.id}`);
  check("le rejeu est signalé", b.replayed === true);
  check("une seule ligne en base", depositsOf(u2).length === 1, String(depositsOf(u2).length));

  /* ---------- 4. Instruction : approbation = seul crédit ---------- */
  section("4. Approbation = le seul crédit");
  const before = balanceOf(u1);
  const ap = Finance.approveDeposit(r1.request.id, { reason: "Reçu MVola n° ABC123" }, { id: 1 });
  check("l'approbation réussit", ap.ok === true, JSON.stringify(ap).slice(0, 120));
  /* Le premier dépôt VALIDÉ déclenche aussi le bonus de bienvenue (1 000 Ar
     verrouillés, règle PRD) : le solde gagne donc montant + bonus. C'est
     volontairement ICI et pas à la demande — sinon cliquer « déposer » sans
     payer offrirait 1 000 Ar de mise. */
  check("le solde augmente du montant exact (+ bonus de bienvenue)",
    balanceOf(u1) === before + 10000 + 1000, `${before} -> ${balanceOf(u1)}`);
  check("le bonus est verrouillé (non retirable)", bonusLockOf(u1) === 1000, "bonus_lock " + bonusLockOf(u1));
  check("la part créditée est bien le montant du dépôt",
    balanceOf(u1) - bonusLockOf(u1) === before + 10000);
  check("le statut devient approved", ap.request.status === "approved");
  check("la référence est conservée", ap.request.reference === "Reçu MVola n° ABC123" || ap.request.reason !== null);

  const ledger = db.prepare("SELECT dir, amount, label FROM transactions WHERE user_id = ? ORDER BY id").all(u1);
  check("deux écritures : le dépôt et le bonus", ledger.length === 2, JSON.stringify(ledger));
  check("le dépôt est un crédit du montant demandé",
    ledger[0] && ledger[0].dir === "in" && ledger[0].amount === 10000 && /Dépôt/.test(ledger[0].label));
  check("le bonus suit le premier dépôt validé", ledger[1] && ledger[1].amount === 1000);

  /* ---------- 5. Pas de double crédit ---------- */
  section("5. Double instruction refusée");
  const again = Finance.approveDeposit(r1.request.id, {}, { id: 1 });
  check("une seconde approbation est refusée (409)", !again.ok && again.status === 409,
    (again.status || "") + " " + (again.code || ""));
  check("le solde n'a pas bougé", balanceOf(u1) === before + 10000 + 1000, "solde " + balanceOf(u1));
  check("toujours deux écritures (aucun second bonus)",
    db.prepare("SELECT COUNT(*) c FROM transactions WHERE user_id = ?").get(u1).c === 2);

  /* ---------- 6. Refus motivé ---------- */
  section("6. Refus");
  const u3 = newUser("DepTest3");
  const r3 = Finance.createDeposit(u3, { amount: 7000 });
  const noReason = Finance.rejectDeposit(r3.request.id, {}, { id: 1 });
  check("un refus sans motif est refusé", !noReason.ok && noReason.code === "MOTIF_MANQUANT");
  const rejected = Finance.rejectDeposit(r3.request.id, { reason: "Aucun encaissement constaté" }, { id: 1 });
  check("un refus motivé réussit", rejected.ok === true);
  check("le statut devient rejected", rejected.request.status === "rejected");
  check("aucun crédit après refus", balanceOf(u3) === 0, "solde " + balanceOf(u3));
  const approveRejected = Finance.approveDeposit(r3.request.id, {}, { id: 1 });
  check("une demande refusée ne peut plus être approuvée", !approveRejected.ok && approveRejected.status === 409);

  /* ---------- 7. Plafonds ---------- */
  section("7. Plafonds");
  const u4 = newUser("DepTest4");
  for (let i = 0; i < Finance.DEPOSIT_PENDING_MAX; i++) Finance.createDeposit(u4, { amount: 1000 + i });
  const overflow = Finance.createDeposit(u4, { amount: 2000 });
  check(`au-delà de ${Finance.DEPOSIT_PENDING_MAX} demandes en attente : refus`,
    !overflow.ok && overflow.code === "DEMANDES_EN_ATTENTE", overflow.code || "acceptée");

  const u5 = newUser("DepTest5");
  for (let i = 0; i < 2; i++) {
    const d = Finance.createDeposit(u5, { amount: Finance.DEPOSIT_MAX });
    const ok = d.ok && Finance.approveDeposit(d.request.id, {}, { id: 1 }).ok;
    if (!ok) check("approbation initiale pour le plafond", false, JSON.stringify(d).slice(0, 100));
  }
  const overCap = Finance.createDeposit(u5, { amount: Finance.DEPOSIT_MAX });
  check("plafond quotidien appliqué", !overCap.ok && overCap.code === "PLAFOND_QUOTIDIEN",
    overCap.code || "acceptée");
  check("les deux dépôts du plafond sont bien crédités (bonus inclus)",
    balanceOf(u5) === Finance.DEPOSIT_MAX * 2 + 1000, "solde " + balanceOf(u5));

  /* ---------- 8. Le solde affiché suit le grand livre ---------- */
  section("8. Cohérence grand livre / solde");
  const sum = db.prepare("SELECT COALESCE(SUM(CASE WHEN dir='in' THEN amount ELSE -amount END),0) s FROM transactions WHERE user_id = ?").get(u1).s;
  check("solde = somme des écritures", sum === balanceOf(u1), `${sum} vs ${balanceOf(u1)}`);

} catch (e) {
  console.error("ERREUR FATALE:", e);
  failures++;
} finally {
  try { db.close(); } catch (e) {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
}

console.log(`\nRESULTAT : ${failures === 0 ? "TOUS LES TESTS PASSENT" : failures + " ECHEC(S)"} (${checks - failures}/${checks})`);
if (failures) { console.log("\nEchecs :"); failed.forEach((f) => console.log("  - " + f)); }
process.exit(failures === 0 ? 0 : 1);
