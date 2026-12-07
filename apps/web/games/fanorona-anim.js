/* =========================================================
   D-aôna — ANIMATION PARTAGÉE DES TROIS PLATEAUX DE FANORONA
   ---------------------------------------------------------
   Un seul système pour le Tsivy (9 × 5), le Dimy (5 × 5) et le Telo (3 × 3) :

     · `plan(before, after, move)` est une fonction PURE : elle compare deux
       tableaux de cases et rend les pions déplacés, pris et apparus ;
     · `play(host, opts)` anime les éléments `.piece[data-cell]` déjà rendus,
       puis rend la main à l'appelant (qui repeint l'état final).

   Aucune règle ici : le coup est fourni par le moteur, ou déduit par plus
   proche voisin pour l'annulation (qui défait parfois deux demi-coups).

   Contraintes tenues : déplacement en 260 ms (left/top + easing doux),
   capture en 200 ms (fondu + léger rétrécissement, une par une), aucune
   animation si `prefers-reduced-motion` est actif. Les éléments sont repérés
   par `data-cell` — le Tsivy et les plateaux de variante le posent.
   ========================================================= */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FanoronaAnim = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MOVE_MS = 260;
  const CAP_MS = 200;
  const APPEAR_MS = 200;

  function reduced() {
    try {
      return !!(typeof window !== "undefined" && window.matchMedia
        && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (e) { return false; }
  }

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
  const now = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());

  /* ---------------------------------------------------------------------
     PLANIFICATION PURE
     `before` / `after` : tableaux de valeurs indexés par case.
     `move` : { from, to, cap? } quand le moteur le connaît.
     `opts.cols` : largeur de la grille, pour la distance du plus proche voisin.
     --------------------------------------------------------------------- */
  function plan(before, after, move, opts) {
    const b = Array.isArray(before) ? before : [];
    const a = Array.isArray(after) ? after : [];
    const n = Math.max(b.length, a.length);
    const o = opts || {};
    const cols = Math.max(1, o.cols | 0 || 1);
    const row = (i) => Math.floor(i / cols);
    const col = (i) => i % cols;
    const dist = (i, j) => Math.abs(row(i) - row(j)) + Math.abs(col(i) - col(j));

    const gone = [];
    const born = [];
    for (let i = 0; i < n; i++) {
      const was = b[i] ? b[i] : 0;
      const is = a[i] ? a[i] : 0;
      if (was && !is) gone.push(i);
      else if (!was && is) born.push(i);
    }

    const moved = [];
    const usedGone = new Set();
    const usedBorn = new Set();

    /* Coup connu : on s'en sert tel quel s'il est cohérent avec les deux
       positions (le pion part d'une case pleine et arrive sur une case qui
       portait la même valeur). */
    if (move && typeof move.from === "number" && typeof move.to === "number"
      && b[move.from] && a[move.to] && b[move.from] === a[move.to]
      && !b[move.to] && !a[move.from]
      && !usedGone.has(move.from) && !usedBorn.has(move.to)) {
      moved.push({ from: move.from, to: move.to, value: a[move.to] });
      usedGone.add(move.from);
      usedBorn.add(move.to);
    } else if (gone.length && born.length) {
      /* Sans coup (annulation d'un tour complet) : appariement au plus proche
         voisin, à valeur égale. Deux pions identiques peuvent permuter sans
         que le joueur y voie une différence. */
      gone.forEach((g) => {
        if (usedGone.has(g)) return;
        let best = -1;
        let bestD = Infinity;
        born.forEach((p) => {
          if (usedBorn.has(p) || a[p] !== b[g]) return;
          const d = dist(g, p);
          if (d < bestD) { bestD = d; best = p; }
        });
        if (best >= 0) {
          moved.push({ from: g, to: best, value: a[best] });
          usedGone.add(g);
          usedBorn.add(best);
        }
      });
    }

    /* Captures : l'ordre du moteur (le long de la ligne) est conservé. */
    const captured = [];
    if (move && Array.isArray(move.cap)) {
      move.cap.forEach((c) => {
        if (typeof c === "number" && b[c] && !a[c] && !usedGone.has(c) && captured.indexOf(c) < 0) captured.push(c);
      });
    }
    gone.forEach((g) => {
      if (!usedGone.has(g) && captured.indexOf(g) < 0) captured.push(g);
    });

    /* Pions restaurés (annulation) : les arrivées non consommées par un
       déplacement. */
    const appeared = born.filter((p) => !usedBorn.has(p));

    return { moved, captured, appeared };
  }

  /* ---------------------------------------------------------------------
     ANIMATION DOM
     --------------------------------------------------------------------- */
  let tail = Promise.resolve();
  function queue(fn) {
    const p = tail.then(fn, fn);
    tail = p.then(() => {}, () => {});
    return p;
  }

  function positionStyle(pos) {
    if (!pos) return null;
    return {
      left: typeof pos.left === "string" ? pos.left : pos.left + "%",
      top: typeof pos.top === "string" ? pos.top : pos.top + "%",
    };
  }

  function defaultPiece(host, cell, value) {
    const list = Array.from(host.querySelectorAll(".piece"));
    let src = null;
    for (let i = 0; i < list.length; i++) {
      if (+list[i].dataset.pawn === value) { src = list[i]; break; }
    }
    const d = src ? src.cloneNode(false) : document.createElement("div");
    const keep = (src ? src.className : "piece " + (value === 1 ? "clair" : "sombre"))
      .split(/\s+/)
      .filter((c) => c && c !== "captured" && c !== "sel" && c !== "playable" && c !== "reject" && c !== "pulse");
    if (keep.indexOf("piece") < 0) keep.unshift("piece");
    d.className = keep.join(" ");
    d.dataset.cell = String(cell);
    d.dataset.pawn = String(value);
    d.style.opacity = "0";
    d.style.scale = ".2";
    return d;
  }

  async function run(host, opts) {
    const o = opts || {};
    const before = Array.isArray(o.before) ? o.before : [];
    const after = Array.isArray(o.after) ? o.after : [];
    const steps = o.plan || plan(before, after, o.move, { cols: o.cols });
    const posOf = typeof o.posOf === "function" ? o.posOf : null;
    if (!posOf) return;

    const cellOf = typeof o.cellOf === "function" ? o.cellOf : (el) => Number(el.dataset.cell);
    const list = Array.from(host.querySelectorAll(".piece"));
    const byCell = new Map();
    list.forEach((el) => {
      const c = cellOf(el);
      if (Number.isFinite(c)) byCell.set(c, el);
    });

    const container = host.querySelector(".pieces") || host;
    const moveMs = Number.isFinite(o.moveMs) ? o.moveMs : MOVE_MS;
    const capMs = Number.isFinite(o.capMs) ? o.capMs : CAP_MS;
    const appearMs = Number.isFinite(o.appearMs) ? o.appearMs : APPEAR_MS;
    const t0 = now();

    host.setAttribute("data-anim", "1");
    try {
      /* 1. Déplacements : ils glissent vers leur case d'arrivée. */
      steps.moved.forEach((m) => {
        const el = byCell.get(m.from);
        const to = positionStyle(posOf(m.to));
        if (!el || !to) return;
        el.style.zIndex = "20";
        el.style.transitionProperty = "left, top, opacity, scale";
        el.style.transitionDuration = moveMs + "ms, " + moveMs + "ms, " + capMs + "ms, " + capMs + "ms";
        el.style.transitionTimingFunction =
          "cubic-bezier(.2,.7,.3,1), cubic-bezier(.2,.7,.3,1), ease-out, ease-out";
        void el.offsetWidth;
        el.style.left = to.left;
        el.style.top = to.top;
      });

      /* 2. Captures : une par une, pour lire la ligne prise. Le CSS
         `.piece.captured` porte déjà le fondu + le rétrécissement. */
      for (const cell of steps.captured) {
        const el = byCell.get(cell);
        if (!el) continue;
        el.style.transitionDuration = capMs + "ms";
        el.style.transitionTimingFunction = "ease-out";
        void el.offsetWidth;
        el.classList.add("captured");
        await wait(capMs);
      }

      /* 3. Réapparitions (annulation) : fondu inverse, une par une. */
      for (const cell of steps.appeared) {
        const value = after[cell] || 0;
        if (!value) continue;
        const el = typeof o.makePiece === "function"
          ? o.makePiece(cell, value)
          : defaultPiece(host, cell, value);
        if (!el) continue;
        const pos = positionStyle(posOf(cell));
        if (pos) { el.style.left = pos.left; el.style.top = pos.top; }
        el.style.transitionProperty = "opacity, scale";
        el.style.transitionDuration = appearMs + "ms";
        el.style.transitionTimingFunction = "ease-out";
        container.appendChild(el);
        void el.offsetWidth;
        el.style.opacity = "";
        el.style.scale = "";
        await wait(appearMs);
      }

      /* Le déplacement dure 260 ms même si les captures ont été plus rapides. */
      const elapsed = now() - t0;
      if (elapsed < moveMs) await wait(moveMs - elapsed);
    } finally {
      host.removeAttribute("data-anim");
    }
  }

  /* `play` sérialise les animations : deux appels ne se chevauchent jamais. */
  function play(host, opts) {
    const o = opts || {};
    if (!host || typeof document === "undefined" || o.instant || reduced()) return Promise.resolve();
    return queue(() => run(host, o)).catch(() => {});
  }

  return { MOVE_MS, CAP_MS, APPEAR_MS, plan, play, reduced };
});

