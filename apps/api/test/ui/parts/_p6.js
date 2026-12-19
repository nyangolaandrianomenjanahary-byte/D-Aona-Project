/* =========================================================================
   S3 — ENTRAÎNEMENT CONTRE L'IA : assistant, plateau, tirage au sort, coups
   ========================================================================= */
async function wizard(page, { mode = "ai", fmt = "blitz", variant = "fanoron-tsivy" }) {
  /* UN CHOIX VAUT « SUIVANT » : depuis le lot « onglet Jeux », la flèche « Suivant »
     n'existe plus et le CTA (lancement) n'apparaît qu'à l'étape 4. On clique donc la
     tuile du jeu, puis le PLATEAU, puis le mode, puis le format — le geste réel d'un
     joueur. Le plateau est une étape à part entière : depuis le lot « trois
     plateaux », taper la tuile du jeu ouvre la sous-vue des variantes DANS l'étape 1
     et c'est la variante qui fait passer à l'étape 2 (les tuiles de mode n'existent
     qu'à `playStep === 2`). Les deux joueurs d'une partie classée doivent choisir le
     MÊME plateau : il est donc nommé explicitement, jamais pris « au hasard ». */
  await goScreen(page, "play");
  const game = page.locator("#play-root .pg-opt[data-game]");
  if (!(await game.count())) return "aucune tuile de jeu à l'étape 1 de l'assistant";
  await game.first().click();          /* étape 1 → sous-vue des plateaux */
  await sleep(400);
  const plat = page.locator(`#play-root .pg-opt[data-variant="${variant}"]`);
  if (!(await plat.count())) return `aucun plateau « ${variant} » à l'étape 1`;
  await plat.first().click();          /* étape 1 (plateau) → 2 */
  await sleep(400);
  const opt = page.locator(`#play-root .pg-opt[data-mode="${mode}"]`);
  if (!(await opt.count())) return `aucune option de mode « ${mode} » à l'étape 2`;
  await opt.first().click();           /* étape 2 → 3 (sauf « défi », voir ci-dessous) */
  await sleep(400);
  if (mode === "defi") {
    /* « Défi » réclame un adversaire ET une mise : il se contente d'afficher son
       formulaire. C'est la MISE qui valide et fait avancer. */
    const w = page.locator("#play-root [data-wager]");
    if (!(await w.count())) return "aucune mise proposée pour le mode défi";
    await w.first().click();           /* étape 2 → 3 */
    await sleep(400);
  }
  if (mode === "online") {
    /* Le matchmaking est un jeu PAR MISE : l'étape 2 affiche le bloc de mise et
       attend un choix (500 Ar par défaut dans le test). */
    const w = page.locator("#play-root [data-wager]");
    if (!(await w.count())) return "aucune mise proposée pour le matchmaking";
    await w.first().click();           /* étape 2 → 3 */
    await sleep(400);
  }
  const f = page.locator(`#play-root .pg-fmt[data-fmt="${fmt}"]`);
  if (!(await f.count())) return `aucun format « ${fmt} » à l'étape 3`;
  const cls = (await f.first().getAttribute("class")) || "";
  if (/off/.test(cls)) return `format « ${fmt} » indisponible pour ce mode`;
  await f.first().click();             /* étape 3 → 4 */
  await sleep(450);
  return true;
}

async function s3_ai(browser) {
  const A = await ensure(browser, "A");

  await step("assistant de jeu : 4 étapes franchies au clic (mode Entraînement IA)", async () => {
    const r = await wizard(A.page, { mode: "ai", fmt: "blitz" });
    if (r !== true) return r;
    const label = await textOf(A.page, "#pg-cta");
    if (!/entraînement/i.test(label || "")) return "libellé final du bouton inattendu : " + label;
    return true;
  });

  await step("lancement : le plateau s'ouvre avec 45 cases et 22 pions de chaque côté", async () => {
    await A.page.click("#pg-cta");
    await sleep(1300);
    if (!(await visible(A.page, "#fanorona-board"))) return "le plateau n'est pas affiché";
    const c = await pieceCounts(A.page);
    if (c.cells !== 45) return `grille incomplète : ${c.cells} cases cliquables (45 attendues)`;
    if (c.me !== 22 || c.opp !== 22) return `pions posés : ${c.me} contre ${c.opp} (22 / 22 attendus)`;
    return true;
  });

  await step("tirage au sort : la modale PILE / FACE est proposée et le choix est accepté", async () => {
    const m = await modalText(A.page);
    if (!/pile|face/i.test(m)) return "aucune modale de tirage au sort : « " + m.slice(0, 70) + " »";
    const enabled = await A.page.evaluate(() => {
      const b = ["choose-pile", "choose-face"]
        .map((id) => document.getElementById(id))
        .filter((e) => e && !e.disabled && e.offsetParent !== null);
      return b.length ? b[0].id : null;
    });
    if (!enabled) return "les deux faces sont indisponibles (tirage bloqué)";
    await A.page.click("#" + enabled);
    const closed = await modalClosed(A.page, 10000);
    if (!closed) return "la modale de tirage ne se referme pas (résultat du tirage affiché durablement)";
    /* Le résultat du tirage ouvre un voile plein écran ; on le referme comme un
       joueur, puis on attend la fin des 3 s de préparation (commune aux trois
       plateaux et, en ligne, synchronisée par le serveur). */
    const tossOpen = await until(A.page, () => {
      const b = document.getElementById("coin-toss");
      return !!b && !b.hidden;
    }, 6000);
    if (tossOpen) await A.page.click("#coin-toss-go").catch(() => {});
    /* On ne consomme PAS la préparation ici : le pas suivant mesure le
       compte à rebours et le verrou, puis attend la fin. */
    return true;
  });

  await step("préparation : compte à rebours visible et plateau verrouillé", async () => {
    const pill = await A.page.evaluate(() => {
      const p = document.getElementById("prep-count");
      const n = document.getElementById("prep-count-num");
      return {
        hidden: !p || p.hidden,
        num: n ? n.textContent : null,
        actif: !!(window.Fanorona && window.Fanorona.isPreparing && window.Fanorona.isPreparing()),
      };
    });
    if (!pill.actif) return "la préparation n'est pas active après le tirage";
    if (pill.hidden) return "le compte à rebours n'est pas affiché";
    if (!/^[123]$/.test(String(pill.num))) return "compte à rebours illisible : « " + pill.num + " »";

    /* Un clic pendant la fenêtre ne doit ni sélectionner ni animer. */
    await A.page.evaluate(() => {
      const g = window.Fanorona.state();
      if (!g || g.turn !== g.playerNum) return;
      for (let r = 0; r < 5; r++)
        for (let c = 0; c < 9; c++)
          if (g.grid[r][c] === g.playerNum) {
            const el = document.querySelector(`#cells .cell[data-r="${r}"][data-c="${c}"]`);
            if (el) { el.click(); return; }
          }
    });
    await sleep(250);
    const locked = await A.page.evaluate(() => ({
      sel: !!document.querySelector(".piece.sel"),
      anim: !!document.querySelector("#fanorona-board[data-anim]"),
      actif: window.Fanorona.isPreparing(),
    }));
    if (!locked.actif) return "la préparation s'est terminée trop tôt pour mesurer le verrou";
    if (locked.sel) return "un clic a sélectionné un pion pendant la préparation";
    if (locked.anim) return "une animation a démarré pendant la préparation";

    const done = await until(A.page, () => !window.Fanorona.isPreparing(), 9000);
    return done ? true : "la préparation de 3 s ne se termine pas";
  });

  await step("un coup joué au clic est accepté par le plateau", async () => {
    const tossOpen = await A.page.evaluate(() => {
      const b = document.getElementById("coin-toss");
      return !!b && !b.hidden;
    });
    if (tossOpen) await A.page.click("#coin-toss-go").catch(() => {});
    const myTurn = await until(A.page, () => {
      const g = window.Fanorona.state();
      const anim = document.querySelector("#fanorona-board[data-anim]");
      return !!g && !g.over && !g.busy && g.turn === g.playerNum &&
        !window.Fanorona.isPreparing() && !anim;
    }, 15000);
    if (!myTurn) return "le joueur n'obtient jamais la main après le tirage";
    if (await modalOpen(A.page)) {
      const m = await modalText(A.page);
      return "une fenêtre recouvre le plateau au moment de jouer : « " + m.slice(0, 70) + " »";
    }
    const before = (await boardState(A.page)).log;
    /* Preuve d'animation : on observe l'attribut `data-anim` posé par le
       système partagé pendant le coup (déplacement / capture). */
    await A.page.evaluate(() => {
      window.__animSeen = false;
      const host = document.getElementById("fanorona-board");
      if (!host) return;
      const obs = new MutationObserver(() => {
        if (host.hasAttribute("data-anim")) window.__animSeen = true;
      });
      obs.observe(host, { attributes: true, attributeFilter: ["data-anim"] });
      window.__animObs = obs;
    });
    const mv = await playMove(A.page);
    if (!mv) return "aucun coup légal cliquable trouvé";
    if (!mv.retenu) {
      return `le clic n'a pas été retenu par le plateau (coup ${mv.from} → ${mv.to}` +
        (mv.avis ? " ; interface : " + mv.avis : "") + ")";
    }
    if (!(await A.page.evaluate(() => window.__animSeen === true))) {
      return "le coup n'a pas déclenché l'animation partagée (data-anim absent)";
    }
    const after = (await boardState(A.page)).log;
    return after > before ? true : "le coup joué n'est pas inscrit au journal des coups";
  });

  await step("l'IA répond automatiquement à son tour", async () => {
    const replied = await until(A.page, () =>
      document.querySelectorAll("#move-log li").length >= 2, 15000);
    if (!replied) return "aucune réponse de l'IA inscrite au journal des coups";
    return (await textOf(A.page, "#turn-banner-name")) !== null ? true : "bandeau de tour illisible";
  });

  await step("annuler le coup défait mon tour ET la réponse de l'IA, plusieurs fois", async () => {
    const readyMine = () => until(A.page, () => {
      const g = window.Fanorona.state();
      const anim = document.querySelector("#fanorona-board[data-anim]");
      return !!g && !g.over && !g.busy && g.turn === g.playerNum &&
        !window.Fanorona.isPreparing() && !anim;
    }, 15000);
    const logLen = () => A.page.evaluate(() => document.querySelectorAll("#move-log li").length);
    const undoEnabled = () => A.page.evaluate(() => {
      const b = document.getElementById("btn-undo");
      return !!b && !b.hidden && !b.disabled;
    });

    if (!(await readyMine())) return "la main n'est pas revenue au joueur";
    if (!(await undoEnabled())) return "le bouton Annuler le coup n'est pas actif";
    const before1 = await logLen();
    await A.page.click("#btn-undo");
    const undone1 = await until(A.page, (n) => {
      const g = window.Fanorona.state();
      return !!g && g.turn === g.playerNum &&
        document.querySelectorAll("#move-log li").length < n;
    }, before1, 10000);
    if (!undone1) return "le journal n'a pas reculé après la première annulation";
    if (!(await readyMine())) return "le plateau reste bloqué après l'annulation";

    /* Deuxième annulation : on rejoue un tour complet, puis on annule encore. */
    const mv = await playMove(A.page);
    if (!mv || !mv.retenu) return "impossible de rejouer après l'annulation";
    if (!(await until(A.page, () => document.querySelectorAll("#move-log li").length >= 2, 15000))) {
      return "l'IA n'a pas répondu après la reprise";
    }
    if (!(await readyMine())) return "la main n'est pas revenue après la seconde manche";
    if (!(await undoEnabled())) return "le bouton n'est pas réactivé pour une deuxième annulation";
    const before2 = await logLen();
    await A.page.click("#btn-undo");
    const undone2 = await until(A.page, (n) =>
      document.querySelectorAll("#move-log li").length < n, before2, 10000);
    return undone2 ? true : "la deuxième annulation n'a pas reculé le journal";
  });

  await step("abandon : confirmation puis écran de résultat affiché", async () => {
    await A.page.click("#btn-resign");
    await sleep(500);
    if (!(await visible(A.page, "#resign-ok"))) return "la confirmation d'abandon ne s'affiche pas";
    await A.page.click("#resign-ok");
    await sleep(1300);
    const m = await modalText(A.page);
    if (!/abandon|résultat|Défaite|Victoire|partie/i.test(m)) return "aucun résultat après abandon : « " + m.slice(0, 70) + " »";
    return true;
  });

  await step("après la partie : aucune partie fantôme encore active", async () => {
    await A.page.keyboard.press("Escape");
    await sleep(400);
    await goScreen(A.page, "home");
    const g = await boardState(A.page);
    if (g && !g.over) return "une partie est encore active alors qu'elle est terminée";
    return true;
  });
}

/* =========================================================================
   S3B — VARIANTES 5×5 ET 3×3 : même préparation, même animateur, même annulation
   ========================================================================= */
async function variantClick(page, cell) {
  return page.evaluate((i) => {
    const el = document.querySelector(`#fanorona-board .fp-cell[data-cell="${i}"]`)
      || document.querySelector(`#fanorona-board .cell[data-cell="${i}"]`);
    if (!el) return false;
    el.click();
    return true;
  }, cell);
}

async function variantPlay(page, game) {
  const mv = await page.evaluate((g) => {
    const E = g === "fanoron-dimy" ? window.FanoronDimy : window.FanoronTelo;
    const st = window.Fanorona.variante();
    if (!st || st.over || st.chain || st.turn !== 1) return null;
    const list = E.legalMoves(st);
    return list && list.length ? list[0] : null;
  }, game);
  if (!mv) return null;
  if (typeof mv.from !== "number" || mv.type === "place") {
    if (!(await variantClick(page, mv.to))) return null;
  } else {
    if (!(await variantClick(page, mv.from))) return null;
    await sleep(160);
    if (!(await variantClick(page, mv.to))) return null;
  }
  return mv;
}

async function s3b_variantes(browser) {
  const A = await ensure(browser, "V");

  for (const game of ["fanoron-dimy", "fanoron-telo"]) {
    await step(`${game} : préparation, coup animé, réponse IA et annulation`, async () => {
      /* Repartir d'un écran Jeux vierge (les étapes de l'assistant vivent en
         mémoire d'onglet) et d'un état de partie propre. */
      await A.page.reload({ waitUntil: "domcontentloaded" });
      await sleep(1600);
      const r = await wizard(A.page, { mode: "ai", fmt: "blitz", variant: game });
      if (r !== true) return r;
      await A.page.click("#pg-cta");
      await sleep(1400);
      if (!(await visible(A.page, "#fanorona-board"))) return "le plateau de variante ne s'ouvre pas";

      /* Tirage puis préparation commune. */
      const enabled = await A.page.evaluate(() => {
        const b = ["choose-pile", "choose-face"]
          .map((id) => document.getElementById(id))
          .filter((e) => e && !e.disabled && e.offsetParent !== null);
        return b.length ? b[0].id : null;
      });
      if (!enabled) return "aucune face disponible au tirage";
      await A.page.click("#" + enabled);
      const toss = await until(A.page, () => {
        const b = document.getElementById("coin-toss");
        return !!b && !b.hidden;
      }, 6000);
      if (toss) await A.page.click("#coin-toss-go").catch(() => {});
      if (!(await until(A.page, () => !window.Fanorona.isPreparing(), 9000)))
        return "la préparation ne se termine pas";

      /* Mon tour (l'IA a pu commencer). */
      if (!(await until(A.page, () => {
        const st = window.Fanorona.variante();
        const anim = document.querySelector("#fanorona-board[data-anim]");
        return !!st && !st.over && st.turn === 1 && !st.chain && !anim && !window.Fanorona.isPreparing();
      }, 15000))) return "le joueur n'obtient jamais la main";

      /* Preuve d'animation partagée sur la variante. */
      await A.page.evaluate(() => {
        window.__animSeen = false;
        const host = document.getElementById("fanorona-board");
        if (!host) return;
        const obs = new MutationObserver(() => {
          if (host.hasAttribute("data-anim")) window.__animSeen = true;
        });
        obs.observe(host, { attributes: true, attributeFilter: ["data-anim"] });
        window.__animObs = obs;
      });
      const mv = await variantPlay(A.page, game);
      if (!mv) return "aucun coup légal n'a pu être joué";
      if (!(await until(A.page, () => window.__animSeen === true, 2000))) {
        return "le coup de variante n'a pas déclenché l'animation partagée";
      }
      /* Une prise peut ouvrir une chaîne : un joueur la clôt (ou la continue).
         Ici on la termine pour rendre la main à l'IA et mesurer son réponse. */
      if (await A.page.evaluate(() => {
        const st = window.Fanorona.variante();
        return !!st && st.turn === 1 && !!st.chain;
      })) {
        await A.page.click("#btn-chain-end").catch(() => {});
        await sleep(900);
      }
      if (!(await until(A.page, () => document.querySelectorAll("#move-log li").length >= 2, 15000)))
        return "l'IA n'a pas répondu";
      if (!(await until(A.page, () => {
        const st = window.Fanorona.variante();
        const anim = document.querySelector("#fanorona-board[data-anim]");
        return !!st && st.turn === 1 && !st.chain && !anim;
      }, 15000))) return "la main n'est pas revenue après la réponse de l'IA";

      const btn = await A.page.evaluate(() => {
        const b = document.getElementById("btn-undo");
        return !!b && !b.hidden && !b.disabled;
      });
      if (!btn) return "le bouton Annuler le coup n'est pas actif en variante";
      const before = await A.page.evaluate(() => document.querySelectorAll("#move-log li").length);
      await A.page.click("#btn-undo");
      const undone = await until(A.page, (n) => {
        const st = window.Fanorona.variante();
        return !!st && st.turn === 1 && document.querySelectorAll("#move-log li").length < n;
      }, before, 10000);
      if (!undone) return "l'annulation n'a pas reculé le journal";

      /* ABANDON : c'est le cas signalé (Fanoron 5 / 3). Le bandeau « Reprendre »
         ne doit PAS rester, et la copie locale doit être effacée. */
      await A.page.click("#btn-resign");
      await sleep(600);
      if (!(await visible(A.page, "#resign-ok"))) return "confirmation d'abandon absente";
      await A.page.click("#resign-ok");
      await sleep(1500);
      await A.page.keyboard.press("Escape").catch(() => {});
      await sleep(400);
      await goScreen(A.page, "home");
      await sleep(700);
      const resumeVisible = await visible(A.page, "#resume-bar");
      if (resumeVisible) return "le bandeau « Reprendre » reste affiché après l'abandon";
      const copie = await A.page.evaluate(() => localStorage.getItem("daona_partie_locale"));
      if (copie) return "la copie locale de la partie abandonnée subsiste";
      return true;
    });
  }

  await step("variante en ligne : l'état serveur monte le plateau et la préparation", async () => {
    /* `go("board")` pose le hash : le routeur active l'écran au tour suivant.
       Sans attendre cette activation, le compte à rebours est calculé alors
       que `#screen-board` est encore caché (`offsetParent === null`), donc la
       pastille reste masquée jusqu'au prochain battement de ticker. On attend
       donc l'écran actif avant d'injecter l'état serveur. */
    await A.page.evaluate(() => { window.App.go("board"); });
    if (!(await until(A.page, () => {
      const s = document.getElementById("screen-board");
      return !!s && s.classList.contains("active");
    }, 5000))) return "l'écran plateau ne s'active pas";
    await A.page.evaluate(() => {
      const E = window.FanoronDimy;
      const s = E.createState();
      const state = {
        game: "fanoron-dimy", board: s.board, turn: s.turn, silent: s.silent,
        chain: null, over: false, winner: 0, reason: null, last: null, moves: [],
        mode: "online", format: { id: "blitz", name: "Blitz", time: 600, label: "10 min" },
        clock: { 1: 600, 2: 600 }, wage: 0,
        player1: { id: 1, pseudo: "V", elo: 1000 },
        player2: { id: 2, pseudo: "Adv", elo: 1000 },
        opponent: { id: 2, pseudo: "Adv", elo: 1000 },
        prepUntil: Date.now() + 3000, serverNow: Date.now(),
      };
      window.Fanorona.applyVarianteState("fanoron-dimy", state, {
        mode: "online", playerNum: 1,
        opponent: { pseudo: "Adv", elo: 1000 }, spectator: false, onMove: () => {},
      });
      /* Même rafraîchissement que `onVariantServerState()` dans l'application. */
      window.Fanorona.tickPrep();
    });
    await sleep(350);
    const d = await A.page.evaluate(() => ({
      cells: document.querySelectorAll("#fanorona-board .fp-cell").length,
      prep: window.Fanorona.isPreparing(),
      pill: !document.getElementById("prep-count").hidden,
      undoHidden: document.getElementById("btn-undo").hidden,
    }));
    if (d.cells !== 25) return "plateau en ligne incomplet : " + d.cells + " cases";
    if (!d.prep) return "la préparation serveur n'est pas active";
    if (!d.pill) return "le compte à rebours n'est pas affiché";
    if (!d.undoHidden) return "le bouton Annuler est visible hors entraînement";
    const done = await until(A.page, () => !window.Fanorona.isPreparing(), 6000);
    return done ? true : "la préparation serveur ne se termine pas";
  });
}
