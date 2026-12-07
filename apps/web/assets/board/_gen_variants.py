"""Génère les variantes responsives du plateau de Fanorona.

Constat d'audit (2026-12-05) : `plateau_clean.webp` pesait 1 432 Ko et
`plateau_clean.png` 2 313 Ko pour un affichage de 700x406 px (362x210 en
mobile) — 99 % du coût était du transport, pas du décodage. Quant à
`plateau_exact.svg` (8,3 Mo, 59 % du déployable), il n'était référencé que
dans deux commentaires : supprimé.

Les variantes ci-dessous sont ce que le navigateur charge réellement :
AVIF d'abord (18,9 Ko à 900 px), WebP ensuite, JPEG en dernier recours.

MASTER : le plus grand WebP produit (1400 px). L'original 1647 px n'est plus
versionné — il n'était plus référencé et pesait 2,3 Mo dans chaque déploiement.
Pour régénérer depuis un master haute résolution, passer le chemin en argument :

    python _gen_variants.py chemin/vers/master.png
"""
import os
import sys
from PIL import Image

BASE = os.path.dirname(os.path.abspath(__file__))
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(BASE, "plateau_clean-1400.webp")
assert os.path.exists(SRC), "master introuvable : " + SRC

img = Image.open(SRC).convert("RGB")
print("source: %s  %dx%d  %.1f Ko" % (os.path.basename(SRC), img.width, img.height, os.path.getsize(SRC) / 1024))

WIDTHS = [500, 900, 1400]
made = []
for w in WIDTHS:
    h = round(img.height * w / img.width)
    resized = img.resize((w, h), Image.LANCZOS)
    for ext, opts in (
        (".avif", {"quality": 55, "speed": 4}),
        (".webp", {"quality": 78, "method": 6}),
    ):
        out = os.path.join(BASE, "plateau_clean-%d%s" % (w, ext))
        resized.save(out, **opts)
        made.append((os.path.basename(out), os.path.getsize(out)))

# Repli pour les navigateurs sans AVIF ni WebP (JPEG, universel) : 118 Ko pour
# 1200 px, contre 2 313 Ko pour le PNG d'origine.
fallback = img.resize((1200, round(img.height * 1200 / img.width)), Image.LANCZOS)
fb = os.path.join(BASE, "plateau_clean-fallback.jpg")
fallback.save(fb, quality=84, optimize=True, progressive=True)
made.append((os.path.basename(fb), os.path.getsize(fb)))

print("\ngénérés :")
for name, size in made:
    print("  %-32s %7.1f Ko" % (name, size / 1024))
print("\ntotal variantes : %.1f Ko (contre %.1f Ko pour l'unique 1647px)" % (
    sum(s for _, s in made) / 1024, os.path.getsize(SRC) / 1024))
