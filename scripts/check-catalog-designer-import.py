#!/usr/bin/env python3
"""Exercise designer media ordering and CSV precedence against a disposable seed."""

import importlib.util
import sqlite3
import sys
from pathlib import Path

path = Path(__file__).with_name("import-catalog-designer-media.py")
spec = importlib.util.spec_from_file_location("designer_import", path)
designer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(designer)

workbook = Path(sys.argv[1])
seed = Path(sys.argv[2]).resolve()


def asset(name):
    return {"filename": f"test-designer-{name}.webp", "width": 900, "height": 900,
            "sizeBytes": 1234, "alt": name}


def relation(db, product, field):
    return db.execute(
        """SELECT f.url FROM files f JOIN files_related_mph r ON r.file_id=f.id
           WHERE r.related_id=? AND r.related_type=? AND r.field=?""",
        (product, designer.PRODUCT, field),
    ).fetchone()[0]


def gallery(db, product):
    return [row[0] for row in db.execute(
        """SELECT f.url FROM products_cmps g
           JOIN files_related_mph r ON r.related_id=g.cmp_id AND r.related_type=g.component_type
           JOIN files f ON f.id=r.file_id
           WHERE g.entity_id=? AND g.field='gallery' ORDER BY g."order" """, (product,)
    )]


with sqlite3.connect(f"{seed.as_uri()}?mode=ro", uri=True) as source, sqlite3.connect(":memory:") as db:
    source.backup(db)
    db.execute("PRAGMA foreign_keys=ON")
    evolution, evolution_doc = db.execute(
        "SELECT id, document_id FROM products WHERE slug='evolution' AND is_active=1"
    ).fetchone()
    balance, balance_doc = db.execute(
        "SELECT id, document_id FROM products WHERE slug='balance' AND is_active=1"
    ).fetchone()
    original_card = relation(db, evolution, "media")
    original_gallery = gallery(db, evolution)
    original_description = db.execute(
        "SELECT page_description FROM products WHERE id=?", (evolution,)
    ).fetchone()[0]
    db.execute("UPDATE products SET page_description=NULL WHERE id=?", (balance,))
    models = [
        {"slug": "evolution", "documentId": evolution_doc, "coverDesktop": asset("desktop"),
         "coverMobile": asset("mobile"), "gallery": [asset("wide"), asset("corner")]},
        {"slug": "balance", "documentId": balance_doc, "coverDesktop": asset("balance-desktop"),
         "coverMobile": asset("balance-mobile"), "gallery": []},
    ]
    designer.apply(db, models, workbook)
    assert relation(db, evolution, "page_cover_desktop") == "/uploads/test-designer-desktop.webp"
    assert relation(db, evolution, "page_cover_mobile") == "/uploads/test-designer-mobile.webp"
    assert relation(db, evolution, "media") == "/uploads/test-designer-wide.webp"
    assert gallery(db, evolution) == ["/uploads/test-designer-corner.webp", original_card, *original_gallery]
    assert db.execute("SELECT page_description FROM products WHERE id=?", (evolution,)).fetchone()[0] == original_description
    assert db.execute("SELECT page_description FROM products WHERE id=?", (balance,)).fetchone()[0] == designer.FALLBACKS["balance"][0]
    assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    changes = db.total_changes
    designer.apply(db, models, workbook)
    assert db.total_changes == changes, "Repeated import changed the database"
    try:
        designer.apply(db, [{**models[0], "documentId": "wrong"}], workbook)
    except ValueError as error:
        assert "does not match" in str(error)
    else:
        raise AssertionError("Mismatched product ID was accepted")
print("Designer media import: exact identity, cover roles, gallery order, CSV precedence and idempotence verified")
