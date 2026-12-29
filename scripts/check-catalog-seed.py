"""Check that the bundled Strapi seed and public snapshots ship the same catalog."""
import json
import sqlite3
from collections import Counter
from pathlib import Path

root = Path(__file__).resolve().parents[1]
seed = root / "strapi-catalog/database/seed/data.db"
with sqlite3.connect(f"{seed.as_uri()}?mode=ro", uri=True) as db:
    actual = Counter(row[0] for row in db.execute("SELECT slug FROM products WHERE is_active = 1"))
    davos_media = dict(db.execute("""
        SELECT l.field, f.url FROM files_related_mph l JOIN files f ON f.id = l.file_id
        JOIN products p ON p.id = l.related_id
        WHERE l.related_type = 'api::product.product' AND p.slug = 'davos'
          AND l.field IN ('media', 'page_cover_desktop', 'page_cover_mobile')
    """))
    assert actual.total() == 30
    assert {row[0] for row in db.execute("SELECT slug FROM products WHERE is_active = 0 AND slug IN ('aspect','premier')")} == {'aspect','premier'}
    ordered = [row[0] for row in db.execute("SELECT slug FROM products WHERE is_active=1 ORDER BY sort_order,id")]
    for field,url in davos_media.items():
        assert (root / "strapi-catalog/public" / url.lstrip("/")).is_file(), (field,url)

def media_url(media):
    return media.get("fallbackSrc") or media.get("src")

for name in ("catalog-products.snapshot.json", "catalog-products-listing.snapshot.json"):
    items = json.loads((root / "public" / name).read_text())["items"]
    expected = Counter(item["slug"] for item in items)
    if actual != expected or [p["slug"] for p in items] != ordered:
        raise SystemExit(f"{name}: extra {dict(actual - expected)}, missing {dict(expected - actual)}")
    davos = next(item for item in items if item["slug"] == "davos")
    if media_url(davos["gallery"][0]) != davos_media["media"]:
        raise SystemExit(f"{name}: Davos listing media does not match the seed")
    if name == "catalog-products.snapshot.json":
        for key, field in (("pageCoverDesktop", "page_cover_desktop"), ("pageCoverMobile", "page_cover_mobile")):
            if media_url(davos[key]) != davos_media["page_cover_desktop"]:
                raise SystemExit(f"{name}: Davos {key} does not match the seed")
print(f"Seed matches both catalog snapshots ({actual.total()} active products)")
