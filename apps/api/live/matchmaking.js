"use strict";
/* Appariement : une file par couple JEU + FORMAT + MISE.
   La cle est "<jeu>/<format>/<mise>" : un joueur de Fanorona ne peut pas tomber
   sur un joueur de Katro, ni sur un adversaire qui n'a pas choisi la meme mise.
   La mise fait partie de la cle : deux mises differentes ne se rencontrent
   jamais, et les files restent aussi simples qu'avant. */
const { mmQueues } = require("./state");

/* Jeu par defaut : le client historique n envoie que `format`. Ce doit etre
   l identifiant du REGISTRE, sinon la file fantome isole les anciens clients. */
const DEFAULT_GAME = require("../games/registry").DEFAULT;

const key = (game, format, wager) => String(game) + "/" + String(format) + "/" + (Number(wager) || 0);
const gameOf = (k) => String(k).split("/")[0];
const formatOf = (k) => String(k).split("/")[1];
const wagerOf = (k) => Number(String(k).split("/")[2]) || 0;

function queueOf(k) {
  if (!mmQueues[k]) mmQueues[k] = [];
  return mmQueues[k];
}

function enqueue(game, format, entry) {
  queueOf(key(game, format, entry && entry.wager)).push(entry);
}

/* Retire l adherent et son adversaire d une file ; renvoie l adversaire ou null.
   On sort TOUJOURS le demandeur de la file : soit il joue, soit il attend. */
function takeOpponent(game, format, userId, wager) {
  const k = key(game, format, wager);
  const q = queueOf(k);
  const opp = q.find((e) => e.userId !== userId && e.mode === "online");
  mmQueues[k] = q.filter((e) => e.userId !== userId && e.userId !== (opp ? opp.userId : null));
  if (!mmQueues[k].length) delete mmQueues[k];
  return opp || null;
}

/* Sort un joueur de TOUTES les files (annulation, deconnexion). */
function removeUser(userId) {
  for (const k of Object.keys(mmQueues)) {
    mmQueues[k] = mmQueues[k].filter((e) => e.userId !== userId);
    if (!mmQueues[k].length) delete mmQueues[k];
  }
}

/* Apparie les files qui contiennent au moins deux joueurs, par Elo croissant.
   Chaque cle portant sa mise, une paire ne peut jamais melanger deux mises.
   Renvoie les paires formees : [{ key, pair: [a, b] }]. */
function drainPairs() {
  const out = [];
  for (const k of Object.keys(mmQueues)) {
    const q = mmQueues[k];
    if (q.length < 2) continue;
    q.sort((a, b) => (a.elo || 0) - (b.elo || 0));
    delete mmQueues[k];
    for (let i = 0; i + 1 < q.length; i += 2) out.push({ key: k, pair: [q[i], q[i + 1]] });
    if (q.length % 2) queueOf(k).push(q[q.length - 1]);
  }
  return out;
}

module.exports = { DEFAULT_GAME, key, gameOf, formatOf, wagerOf, enqueue, takeOpponent, removeUser, drainPairs };