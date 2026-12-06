#!/usr/bin/env python3
"""Verify the client CSV import against a disposable copy of the bundled seed."""
import importlib.util
import sqlite3
import sys
from pathlib import Path

path = Path(__file__).with_name("update-catalog-from-xlsx.py")
spec = importlib.util.spec_from_file_location("catalog_import", path)
catalog = importlib.util.module_from_spec(spec)
spec.loader.exec_module(catalog)

rows = catalog.read_rows(Path(sys.argv[1]))
seed = catalog.DB.parents[1] / "database/seed/data.db"
with sqlite3.connect(f"{seed.as_uri()}?mode=ro", uri=True) as source, sqlite3.connect(":memory:") as db:
    source.backup(db)
    db.execute("PRAGMA foreign_keys = ON")
    assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    expected_names = {catalog.key(row["Название"]) for row in rows}
    assert {catalog.key(row[0]) for row in db.execute("SELECT name FROM products WHERE is_active = 1")} == expected_names
    catalog.sync(db, rows, create_missing=True, authoritative=True)
    assert db.total_changes == 0, "Bundled seed differs from the client CSV"
    db.execute("UPDATE products SET is_active = 1, name = 'Дуал OLD' WHERE slug = 'dual'")
    db.execute("UPDATE products SET is_active = 0, name = 'Аспект OLD', height_cm = 20 WHERE slug = 'aspect'")
    db.execute("UPDATE products SET height_cm = 1 WHERE slug = 'lider'")
    db.execute("DELETE FROM products WHERE slug IN ('bliss', 'balance')")
    count, hidden, missing, created = catalog.sync(db, rows, create_missing=True, authoritative=True)
    assert count == len(rows) == 32 and not missing
    assert set(created) == {"bliss", "balance"}
    assert "dual" in hidden
    assert db.execute("SELECT is_active FROM products WHERE slug = 'dual'").fetchone()[0] == 0
    assert db.execute("SELECT name, is_active, height_cm FROM products WHERE slug = 'aspect'").fetchone()[:] == (
        "Аспект", 1, 20,
    )
    assert db.execute("SELECT height_cm FROM products WHERE slug = 'lider'").fetchone()[0] == 25
    assert {catalog.key(row[0]) for row in db.execute("SELECT name FROM products WHERE is_active = 1")} == expected_names
    assert not db.execute("PRAGMA foreign_key_check").fetchall()
    changes = db.total_changes
    catalog.sync(db, rows, create_missing=True, authoritative=True)
    assert db.total_changes == changes
print("CSV: 32 active products, creation, deactivation, partial updates, and idempotence verified")
