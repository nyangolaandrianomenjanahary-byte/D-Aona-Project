/* =========================================================
   D-aôna — MOTEUR DE REGLES FANORONA (commun, geometrie parametree)
   ---------------------------------------------------------
   UN SEUL algorithme pour tous les plateaux de capture : le 9 x 5 du
   Fanoron-Tsivy (reference) et le 5 x 5 du Fanoron-Dimy. Ce qui change d'un
   plateau a l'autre se limite au nombre de cases (rows/cols, qui fixe aussi la
   position de depart, donc le nombre de pions) ; les regles sont identiques :

     - deplacement libre le long des lignes gravees : orthogonal partout,
       diagonal UNIQUEMENT depuis un point fort ((ligne + colonne) paire) ;
     - prise par APPROCHE (pions adverses alignes derriere l'arrivee) et par
       RETRAIT (derriere le depart) ;
     - prises en CHAINE : le meme pion continue tant que des prises restent,
       sans revenir sur ses pas ni repasser sur une intersection ;
     - une case d'arrivee occupee interdit le pas.

   Aucune dependance DOM, aucune horloge, aucun etat de session : toutes les
   fonctions sont PURES. Le navigateur le charge comme script
   (`window.FanoronaRules`) et le serveur le `require()` — UNE seule copie des
   regles, donc aucune divergence client/serveur possible par construction.

   Representation : grille 2D `grid[r][c]` (1 = clairs, 2 = sombres, 0 = vide),
   coups `{ from:[r,c], to:[r,c], dir:[dr,dc], kind:"apr"|"ret"|"paika", cap:[[r,c],...] }`.

   Les plateaux qui ne suivent pas ces regles (Fanoron-Telo : pose puis
   glisse, sans prise, victoire par alignement) gardent leur propre moteur.
   ========================================================= */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FanoronaRules = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /* Cree le moteur d'un plateau. `rows` doit etre impair : la rangee mediane
     porte l'alternance des camps et le point libre central. */
  function create(cfg) {
    const o = cfg || {};
    const ROWS = o.rows, COLS = o.cols;
    if (!Number.isInteger(ROWS) || !Number.isInteger(COLS) || ROWS < 3 || COLS < 3 || ROWS % 2 !== 1) {
      throw new Error("fanorona-rules : rows (impair >= 3) et cols (>= 3) attendus");
    }
    const CELLS = ROWS * COLS;

    const DIRS = [];
    for (let dr = -1; dr <= 1; dr++)
      for (let dc = -1; dc <= 1; dc++)
        if (dr || dc) DIRS.push([dr, dc]);

    const inBoard = (r, c) => r >= 0 && r < ROWS && c >= 0 && c < COLS;
    /* Point fort : seule une intersection « etoile / losange » du plateau
       grave porte des diagonales. Un pas diagonal conserve la parite de
       (r + c), donc depart et arrivee sont tous deux des points forts. */
    const even = (r, c) => (r + c) % 2 === 0;

    function countPieces(grid, who) {
      let n = 0;
      for (let r = 0; r < ROWS; r++)
        for (let c = 0; c < COLS; c++) if (grid[r][c] === who) n++;
      return n;
    }

    /* Position de depart : deux rangees pleines par camp, rangee mediane
       alternee, centre vide. 5 x 9 -> 22 pions par camp ; 5 x 5 -> 12. */
    function initialGrid() {
      const g = Array.from({ length: ROWS }, () => Array(COLS).fill(0));
      const mid = (ROWS - 1) / 2;
      for (let c = 0; c < COLS; c++) {
        for (let r = 0; r < mid; r++) g[r][c] = 2;
        for (let r = mid + 1; r < ROWS; r++) g[r][c] = 1;
        g[mid][c] = c % 2 === 0 ? 2 : 1;
      }
      g[mid][(COLS - 1) / 2] = 0;
      return g;
    }

    /* Pions par camp, DEDUITS du plateau initial : une valeur de configuration
       en plus serait une valeur a garder synchronisee a la main. */
    const PAWNS_PER_PLAYER = countPieces(initialGrid(), 1);

    function movesFrom(grid, r, c, me, chain) {
      const enemy = me === 1 ? 2 : 1;
      const out = [];
      for (const [dr, dc] of DIRS) {
        // Diagonale : permise UNIQUEMENT depuis un point fort ((r+c) pair) — sur le
        // plateau grave, les croisements obliques (motifs etoile/losange) n'existent
        // qu'a ces intersections. Un pas diagonal conserve la parite de (r+c), donc
        // l'arrivee est aussi un point fort.
        if (dr !== 0 && dc !== 0 && !even(r, c)) continue;
        if (chain && chain.lastDir && chain.lastDir[0] === dr && chain.lastDir[1] === dc) continue;
        const nr = r + dr, nc = c + dc;
        if (!inBoard(nr, nc) || grid[nr][nc] !== 0) continue;
        if (chain && chain.visited && chain.visited.has(nr + "," + nc)) continue;

        const apr = [];
        let ar = nr + dr, ac = nc + dc;
        while (inBoard(ar, ac) && grid[ar][ac] === enemy) { apr.push([ar, ac]); ar += dr; ac += dc; }

        const ret = [];
        let wr = r - dr, wc = c - dc;
        while (inBoard(wr, wc) && grid[wr][wc] === enemy) { ret.push([wr, wc]); wr -= dr; wc -= dc; }

        if (apr.length) out.push({ from: [r, c], to: [nr, nc], dir: [dr, dc], kind: "apr", cap: apr });
        if (ret.length) out.push({ from: [r, c], to: [nr, nc], dir: [dr, dc], kind: "ret", cap: ret });
        if (!apr.length && !ret.length) out.push({ from: [r, c], to: [nr, nc], dir: [dr, dc], kind: "paika", cap: [] });
      }
      return out;
    }

    function legalMoves(grid, me, chain) {
      if (chain) {
        return movesFrom(grid, chain.pos[0], chain.pos[1], me, chain).filter((m) => m.cap.length);
      }
      let all = [];
      for (let r = 0; r < ROWS; r++)
        for (let c = 0; c < COLS; c++)
          if (grid[r][c] === me) all = all.concat(movesFrom(grid, r, c, me, null));
      /* DEPLACEMENT LIBRE (regle du produit) : la prise n'est JAMAIS obligatoire.
         Tous les pas vers une intersection vide sont permis — les prises restent
         automatiques quand la geometrie les declenche (approche/retrait), et la
         continuation de chaine (cas `chain` ci-dessus) exige toujours une prise.
         Une case d'arrivee occupee — pion adverse ou allie — interdit le pas :
         c'est le « chemin bloque ». */
      return all;
    }

    function checkWin(grid) {
      const me = countPieces(grid, 1), opp = countPieces(grid, 2);
      if (!opp) return 1;
      if (!me) return 2;
      return 0;
    }

    function computeEloDelta(playerElo, oppElo, result) {
      const expected = 1 / (1 + Math.pow(10, (oppElo - playerElo) / 400));
      return Math.round(32 * (result - expected));
    }

    return {
      ROWS, COLS, CELLS, PAWNS_PER_PLAYER, DIRS,
      inBoard, even, countPieces,
      initialGrid, movesFrom, legalMoves, checkWin, computeEloDelta,
    };
  }

  return { create };
});
