"use strict";
const assert = require("node:assert");
const mm = require("../live/matchmaking");

/* Deux jeux, meme format et meme mise : aucune paire ne doit se former. */
mm.enqueue("fanorona", "blitz", { userId: 1, mode: "online", elo: 1000, wager: 500 });
mm.enqueue("katro", "blitz", { userId: 2, mode: "online", elo: 1000, wager: 500 });
assert.strictEqual(mm.drainPairs().length, 0, "deux jeux differents se sont apparies");

/* Un second joueur du MEME jeu, MEME mise : la paire se forme. */
mm.enqueue("fanorona", "blitz", { userId: 3, mode: "online", elo: 900, wager: 500 });
const pairs = mm.drainPairs();
assert.strictEqual(pairs.length, 1, "la paire fanorona/blitz/500 n a pas ete formee");
assert.strictEqual(pairs[0].key, "fanorona/blitz/500");
assert.strictEqual(mm.formatOf(pairs[0].key), "blitz");
assert.strictEqual(mm.gameOf(pairs[0].key), "fanorona");
assert.strictEqual(mm.wagerOf(pairs[0].key), 500);
assert.deepStrictEqual(pairs[0].pair.map((e) => e.userId).sort(), [1, 3]);
assert.deepStrictEqual(pairs[0].pair.map((e) => e.wager), [500, 500]);

/* Le joueur katro reste seul dans sa file : il n a pas ete consomme. */
assert.strictEqual(mm.takeOpponent("katro", "blitz", 2, 500), null);

/* Deux mises differentes ne se rencontrent JAMAIS, meme jeu et meme format. */
mm.enqueue("fanorona", "blitz", { userId: 4, mode: "online", elo: 1000, wager: 1000 });
mm.enqueue("fanorona", "blitz", { userId: 5, mode: "online", elo: 1000, wager: 500 });
assert.strictEqual(mm.drainPairs().length, 0, "deux mises differentes se sont appariees");

/* Sortie de file par annulation / deconnexion (toutes mises confondues). */
mm.enqueue("fanorona", "rapide", { userId: 9, mode: "online", wager: 500 });
mm.removeUser(9);
assert.strictEqual(mm.takeOpponent("fanorona", "rapide", 42, 500), null);

console.log("PREUVE OK : files etanches par jeu/format/mise, paires correctes, purges effectives");