/* Fanoron-Tsivy - REGLES (facade).
   ---------------------------------------------------------
   Ce plateau n'a plus de moteur a lui : les regles vivent dans le moteur
   COMMUN `apps/web/games/fanorona-rules.js`, configure pour 5 rangees x
   9 colonnes. Ce fichier ne fait que fixer la geometrie et reexporter le
   contrat attendu par ./session.js (ROWS, COLS, DIRS, inBoard, even,
   countPieces, initialGrid, movesFrom, legalMoves, checkWin, computeEloDelta).

   Une seule copie des regles : le 5 x 5 du Dimy est la MEME configuration,
   avec rows/cols differents (les prises en chaine sont communes). */

"use strict";

module.exports = require("../../../../apps/web/games/fanorona-rules.js").create({ rows: 5, cols: 9 });
