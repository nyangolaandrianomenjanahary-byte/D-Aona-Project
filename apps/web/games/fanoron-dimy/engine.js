/* =========================================================
   D-aôna — Fanoron-dimy : moteur de règles (grille 5 × 5)
   ---------------------------------------------------------
   MEMES REGLES QUE LE FANORON-TSIVY (plateau de reference) : le seul ecart
   entre les deux plateaux est geometrique — 5 rangees x 5 colonnes au lieu de
   5 x 9, donc 12 pions par camp au lieu de 22.

   Les regles elles-memes vivent dans UN SEUL fichier, le moteur commun
   `games/fanorona-rules.js` (cree ici pour 5 x 5). Ce module n'ajoute que ce
   que ce plateau demande en plus :

     - une representation PLATE (`board[i]`, `i = ligne * 5 + colonne`) pour
       l'interface et le protocole serveur, convertie en grille 2D au passage ;
     - le compteur de « pietinement » (nulle apres SILENT_LIMIT demi-coups
       sans prise), qui n'existe pas sur le Tsivy.

   Aucune dependance DOM, aucune horloge : toutes les fonctions sont PURES
   (l'etat recu n'est jamais modifie). Le navigateur le charge comme script
   (`window.FanoronDimy`, apres `games/fanorona-rules.js`) et les tests le
   `require()`.

   Numérotation des cases (identique au rendu), index = ligne * 5 + colonne :

         0  1  2  3  4
         5  6  7  8  9
        10 11 12 13 14
        15 16 17 18 19
        20 21 22 23 24
   ========================================================= */
(function (root, factory) {
  const R = (root && root.FanoronaRules)
    || (typeof require === "function" ? require("../fanorona-rules.js") : null);
  const api = factory(R);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FanoronDimy = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (R) {
  "use strict";

  if (!R || typeof R.create !== "function") {
    throw new Error("Fanoron-dimy : games/fanorona-rules.js doit etre charge avant engine.js");
  }

  const G = R.create({ rows: 5, cols: 5 });

  const ROWS = G.ROWS;
  const COLS = G.COLS;
  const SIZE = 5;
  const CELLS = G.CELLS;
  const PAWNS_PER_PLAYER = G.PAWNS_PER_PLAYER;
  /* Nulle de « pietinement » : 60 demi-coups sans la moindre prise. Le
     fanorona ne connait pas la nulle par repetition, mais une partie sans
     prise ne peut pas se conclure — mieux vaut l'annoncer que boucler. */
  const SILENT_LIMIT = 60;
  const REASON = { CAPTURE: "capture", BLOCKED: "blocage", DRAW: "nulle" };
  const DIRS = G.DIRS;

  const index = (r, c) => r * COLS + c;
  const rowOf = (i) => Math.floor(i / COLS);
  const colOf = (i) => i % COLS;
  const other = (p) => (p === 1 ? 2 : 1);
  const onBoard = (i) => Number.isInteger(i) && i >= 0 && i < CELLS;
  const inBoard = (r, c) => G.inBoard(r, c);
  /* Point fort : seule une intersection « étoile / losange » du plateau
     gravé porte des diagonales (meme regle que le moteur commun). */
  const strong = (r, c) => G.even(r, c);

  /* ---------- Conversions plat <-> grille 2D ---------- */
  function toGrid(board) {
    const g = [];
    for (let r = 0; r < ROWS; r++) g.push(board.slice(r * COLS, (r + 1) * COLS));
    return g;
  }
  function fromGrid(grid) {
    const b = [];
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) b.push(grid[r][c]);
    return b;
  }
  /* Chaine 2D du moteur commun : `visited` y est un ensemble de "r,c". */
  function toChain2d(chain) {
    if (!chain) return null;
    const visited = new Set();
    for (let i = 0; i < chain.visited.length; i++) {
      visited.add(rowOf(chain.visited[i]) + "," + colOf(chain.visited[i]));
    }
    return { pos: [rowOf(chain.from), colOf(chain.from)], visited, lastDir: chain.lastDir };
  }

  function countPieces(board, player) {
    let n = 0;
    for (let i = 0; i < CELLS; i++) if (board[i] === player) n++;
    return n;
  }

  /* Position de depart : deux rangees pleines par camp, rangee centrale
     alternee, centre vide — 12 pions de chaque cote, 1 point libre. */
  const initialBoard = () => fromGrid(G.initialGrid());

  /* ---------- Création / copie d'état ---------- */
  function createState(opts) {
    const o = opts || {};
    let board;
    if (Array.isArray(o.board)) {
      board = o.board.slice(0, CELLS).map((v) => (v === 1 || v === 2 ? v : 0));
      while (board.length < CELLS) board.push(0);
    } else {
      board = initialBoard();
    }
    const state = {
      board,
      turn: o.turn === 2 ? 2 : 1,
      silent: Number.isInteger(o.silent) ? o.silent : 0,
      chain: null,
      over: false,
      winner: 0,
      reason: null,
      last: null,
    };
    const st = status(state);
    state.over = st.over;
    state.winner = st.winner;
    state.reason = st.reason;
    return state;
  }

  function clone(state) {
    return {
      board: state.board.slice(),
      turn: state.turn,
      silent: state.silent || 0,
      chain: state.chain
        ? { from: state.chain.from, visited: state.chain.visited.slice(), lastDir: state.chain.lastDir.slice() }
        : null,
      over: !!state.over,
      winner: state.winner || 0,
      reason: state.reason || null,
      last: state.last ? { from: state.last.from, to: state.last.to, cap: state.last.cap.slice() } : null,
    };
  }

  /* Signature compacte : plateau + trait (+ pion en chaine). Sert aux tests,
     aux tables et aux gardes de repetition. */
  function key(state) {
    return state.board.join("") + "|" + state.turn + (state.chain ? "|" + state.chain.from : "");
  }

  /* ---------- Coups ---------- */
  /* Tous les coups possibles d'un pion donné. Un couple (départ, arrivée)
     peut produire DEUX coups : approche et retrait, avec des prises
     différentes. Les deux sont proposés — c'est le joueur qui choisit. */
  function movesFrom(board, from, me, chain) {
    if (!onBoard(from) || board[from] !== me) return [];
    const raw = G.movesFrom(toGrid(board), rowOf(from), colOf(from), me, toChain2d(chain));
    return raw.map((m) => ({
      from,
      to: index(m.to[0], m.to[1]),
      dir: m.dir,
      kind: m.kind,
      cap: m.cap.map((p) => index(p[0], p[1])),
    }));
  }

  /* Tous les coups du joueur au trait, les plus gourmands d'abord : quand
     l'interface propose `{ from, to }` sans préciser le sens, c'est la prise
     la plus forte qui l'emporte. Pendant une CHAINE, seuls les coups du pion
     en chaine sont legaux. */
  function legalMoves(state) {
    if (!state || state.over) return [];
    const me = state.turn;
    if (state.chain) {
      return movesFrom(state.board, state.chain.from, me, state.chain).filter((m) => m.cap.length);
    }
    let all = [];
    for (let i = 0; i < CELLS; i++)
      if (state.board[i] === me) all = all.concat(movesFrom(state.board, i, me, null));
    return all.sort((a, b) => b.cap.length - a.cap.length);
  }

  function findLegal(state, move) {
    if (!state || state.over || !move) return null;
    if (!onBoard(move.from) || !onBoard(move.to) || move.from === move.to) return null;
    const list = legalMoves(state);
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (m.from !== move.from || m.to !== move.to) continue;
      if (move.kind && m.kind !== move.kind) continue;
      return m;
    }
    return null;
  }

  function isLegal(state, move) {
    return !!findLegal(state, move);
  }

  /* Applique un coup et rend un NOUVEL état. Aucun effet de bord :
     l'état d'entrée reste intact (l'appelant décide de le remplacer).
     PRISE EN CHAÎNE (règle du Tsivy) : tant que le pion qui vient de prendre
     peut encore prendre, la main NE PASSE PAS — `chain` porte alors sa
     position, les cases déjà parcourues et la direction d'où il vient. */
  function applyMove(state, move) {
    const m = findLegal(state, move);
    if (!m) return { ok: false, error: "illegal", state };

    const board = state.board.slice();
    board[m.from] = 0;
    board[m.to] = state.turn;
    for (let i = 0; i < m.cap.length; i++) board[m.cap[i]] = 0;

    let chain = null;
    let turn = other(state.turn);
    if (m.cap.length) {
      const visited = state.chain ? state.chain.visited.slice() : [m.from];
      visited.push(m.to);
      const suite = { from: m.to, visited, lastDir: m.dir.slice() };
      if (movesFrom(board, m.to, state.turn, suite).some((x) => x.cap.length)) {
        chain = suite;
        turn = state.turn;
      }
    }

    const next = {
      board,
      turn,
      silent: m.cap.length ? 0 : (state.silent || 0) + 1,
      chain,
      over: false,
      winner: 0,
      reason: null,
      last: { from: m.from, to: m.to, cap: m.cap.slice() },
    };
    const st = status(next);
    next.over = st.over;
    next.winner = st.winner;
    next.reason = st.reason;
    return { ok: true, state: next, move: m, chain: !!chain };
  }

  /* Clôt la chaîne en cours : la main passe à l'adversaire. C'est le geste
     « Terminer la prise » du plateau — la chaîne n'est jamais obligatoire. */
  function endChain(state) {
    if (!state || state.over) return { ok: false, error: "Partie terminée", state };
    if (!state.chain) return { ok: false, error: "Pas de chaîne active", state };
    const next = Object.assign({}, state, { chain: null, turn: other(state.turn) });
    const st = status(next);
    next.over = st.over;
    next.winner = st.winner;
    next.reason = st.reason;
    return { ok: true, state: next, gameOver: st.over, winner: st.winner, reason: st.reason };
  }

  /* ---------- Fin de partie ---------- */
  function status(state) {
    if (!state) return { over: false, winner: 0, reason: null };
    if (state.over) return { over: true, winner: state.winner || 0, reason: state.reason || null };

    const me = countPieces(state.board, state.turn);
    const opp = countPieces(state.board, other(state.turn));
    if (!opp) return { over: true, winner: state.turn, reason: REASON.CAPTURE };
    if (!me) return { over: true, winner: other(state.turn), reason: REASON.CAPTURE };
    if ((state.silent || 0) >= SILENT_LIMIT) return { over: true, winner: 0, reason: REASON.DRAW };
    /* Une chaîne en cours n'est pas un blocage : son pion vient de prendre,
       il lui reste forcément une prise (sinon la chaîne serait close). */
    if (!state.chain && !legalMoves(state).length) {
      return { over: true, winner: other(state.turn), reason: REASON.BLOCKED };
    }
    return { over: false, winner: 0, reason: null };
  }

  return {
    ROWS, COLS, SIZE, CELLS, PAWNS_PER_PLAYER, SILENT_LIMIT, REASON, DIRS,
    index, rowOf, colOf, other, onBoard, inBoard, strong, countPieces,
    initialBoard, createState, clone, key,
    movesFrom, legalMoves, findLegal, isLegal, applyMove, endChain, status,
  };
});
