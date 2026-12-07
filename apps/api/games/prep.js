/* =========================================================
   D-aôna — PRÉPARATION DE PARTIE (source unique, côté serveur)
   ---------------------------------------------------------
   Après le tirage (ou à l'ouverture d'un plateau qui n'en a pas), les
   pions restent immobiles pendant PREP_MS. La valeur est partagée par les
   TROIS sessions : le socle n'a donc qu'une seule durée à connaître, et
   les deux joueurs reçoivent le même `prepUntil`.

   Aucune règle de jeu ici : seulement une fenêtre de temps.
   ========================================================= */
"use strict";

const PREP_MS = 3000;

/* Début de la préparation. `ms` permet aux tests de raccourcir la fenêtre
   sans changer la constante du produit. */
function begin(ms) {
  const wait = Number.isFinite(ms) && ms >= 0 ? ms : PREP_MS;
  return Date.now() + wait;
}

/* Millisecondes restantes (0 quand la partie peut commencer). */
function remaining(session, now) {
  if (!session || !Number.isFinite(session.prepUntil)) return 0;
  const t = Number.isFinite(now) ? now : Date.now();
  return Math.max(0, session.prepUntil - t);
}

function isPreparing(session, now) {
  return remaining(session, now) > 0;
}

module.exports = { PREP_MS, begin, remaining, isPreparing };
