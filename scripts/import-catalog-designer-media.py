#!/usr/bin/env python3
"""Wire prepared designer assets into an isolated copy of the Strapi seed."""

import argparse
import hashlib
import importlib.util
import json
import sqlite3
import time
from pathlib import Path

PRODUCT = "api::product.product"
GALLERY = "catalog.product-gallery-item"
FALLBACKS = {
    "balance": ("Беспружинный матрас. Высота 17 см.", "Хлопковый тик, стёганный на синтепоне"),
    "bliss": ("Пружинный матрас. Высота 20 см.", "Хлопковый тик, стёганный на синтепоне"),
    "orient": ("Пружинный матрас. Высота 19 см.", None),
    "orient-plus": ("Пружинный матрас. Высота 20 см.", None),
}


def catalog_importer():
    spec = importlib.util.spec_from_file_location(
        "catalog_csv", Path(__file__).with_name("update-catalog-from-xlsx.py")
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def add_file(db, asset, product_name, now):
    filename = asset["filename"]
    file_url = f"/uploads/{filename}"
    existing = db.execute("SELECT id, width, height FROM files WHERE url = ?", (file_url,)).fetchall()
    if existing:
        if len(existing) != 1 or tuple(existing[0])[1:] != (asset["width"], asset["height"]):
            raise ValueError(f"Media URL is ambiguous or has different dimensions: {file_url}")
        return existing[0][0]
    ext = Path(filename).suffix
    mime = {".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".avif": "image/avif"}[ext]
    role = asset["alt"].split(" — ", 1)[-1]
    return db.execute(
        """INSERT INTO files (document_id, name, alternative_text, width, height, hash, ext,
                  mime, size, url, provider, folder_path, created_at, updated_at, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'local', '/', ?, ?, ?)""",
        (
            hashlib.sha256(filename.encode()).hexdigest()[:24], filename, f"{product_name} — {role}",
            asset["width"], asset["height"], Path(filename).stem, ext, mime,
            asset["sizeBytes"] / 1000, file_url, now, now, now,
        ),
    ).lastrowid


def replace_product_media(db, product_id, field, file_id):
    existing = db.execute(
        "SELECT id, file_id FROM files_related_mph WHERE related_id=? AND related_type=? AND field=?",
        (product_id, PRODUCT, field),
    ).fetchall()
    if len(existing) > 1:
        raise ValueError(f"Product {product_id} has multiple values for {field}")
    if existing:
        db.execute(
            "UPDATE files_related_mph SET file_id=? WHERE id=? AND file_id IS NOT ?",
            (file_id, existing[0][0], file_id),
        )
        return existing[0][1]
    db.execute(
        'INSERT INTO files_related_mph (file_id, related_id, related_type, field, "order") VALUES (?, ?, ?, ?, 1)',
        (file_id, product_id, PRODUCT, field),
    )
    return None


def prepend_gallery(db, product_id, selected, former_primary):
    existing = db.execute(
        """SELECT r.id, f.file_id FROM products_cmps r
           LEFT JOIN files_related_mph f ON f.related_id=r.cmp_id
              AND f.related_type=r.component_type AND f.field='slide_image'
           WHERE r.entity_id=? AND r.field='gallery' ORDER BY r."order", r.id""",
        (product_id,),
    ).fetchall()
    existing_by_file = {file_id: rel_id for rel_id, file_id in existing if file_id is not None}
    ordered = []
    for file_id, alt in [*selected[1:], former_primary]:
        if not file_id or file_id == selected[0][0]:
            continue
        relation_id = existing_by_file.get(file_id)
        if relation_id is None:
            component_id = db.execute(
                "INSERT INTO components_catalog_product_gallery_items (alt_text) VALUES (?)", (alt,)
            ).lastrowid
            db.execute(
                """INSERT INTO files_related_mph (file_id, related_id, related_type, field, "order")
                   VALUES (?, ?, ?, 'slide_image', 1)""",
                (file_id, component_id, GALLERY),
            )
            relation_id = db.execute(
                """INSERT INTO products_cmps (entity_id, cmp_id, component_type, field, "order")
                   VALUES (?, ?, ?, 'gallery', ?)""",
                (product_id, component_id, GALLERY, len(ordered) + 1),
            ).lastrowid
        if relation_id not in ordered:
            ordered.append(relation_id)
    ordered.extend(rel_id for rel_id, _ in existing if rel_id not in ordered)
    for index, relation_id in enumerate(ordered, 1):
        db.execute(
            'UPDATE products_cmps SET "order"=? WHERE id=? AND "order" IS NOT ?',
            (index, relation_id, index),
        )


def apply(db, models, workbook):
    csv = catalog_importer()
    rows = csv.read_rows(workbook)
    by_name = {csv.key(row["Название"]): row for row in rows}
    csv.sync(db, rows, create_missing=True, authoritative=True)
    slugs = [model["slug"] for model in models]
    if len(slugs) != len(set(slugs)):
        raise ValueError("Designer manifest contains duplicate products")
    now = time.time_ns() // 1_000_000
    for model in models:
        slug = model["slug"]
        products = db.execute(
            "SELECT id, name, document_id FROM products WHERE slug=? AND is_active=1", (slug,)
        ).fetchall()
        if not products or {product[2] for product in products} != {model["documentId"]}:
            raise ValueError(f"Designer selection does not match the Strapi product: {slug}")
        product_name = products[0][1]
        desktop = add_file(db, model["coverDesktop"], product_name, now)
        mobile = add_file(db, model["coverMobile"], product_name, now)
        selected = [
            (add_file(db, image, product_name, now), f'{product_name} — {image["alt"].split(" — ", 1)[-1]}')
            for image in model["gallery"]
        ]
        for product_id, name, _ in products:
            replace_product_media(db, product_id, "page_cover_desktop", desktop)
            replace_product_media(db, product_id, "page_cover_mobile", mobile)
            if selected:
                old_file = replace_product_media(db, product_id, "media", selected[0][0])
                prepend_gallery(db, product_id, selected, (old_file, f"{name} — фото матраса"))
            row = by_name[csv.key(name)]
            for field, column, value in zip(
                ("page_description", "cover_description"),
                ("Описание товара", "Чехол"),
                FALLBACKS.get(slug, (None, None)),
            ):
                if value and not row.get(column):
                    db.execute(
                        f"UPDATE products SET {field}=? WHERE id=? AND trim(coalesce({field}, ''))=''",
                        (value, product_id),
                    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook", type=Path)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("database", type=Path, help="Local copy of the seed")
    args = parser.parse_args()
    models = json.loads(args.manifest.read_text(encoding="utf-8"))["models"]
    if len(models) != 29:
        raise ValueError(f"Expected 29 designer models, got {len(models)}")
    for model in models:
        for image in [model["coverDesktop"], model["coverMobile"], *model["gallery"]]:
            filename = image["filename"]
            if Path(filename).name != filename:
                raise ValueError(f"Invalid media basename: {filename}")
            data = (args.manifest.parent / filename).read_bytes()
            if len(data) != image["sizeBytes"] or hashlib.sha256(data).hexdigest() != image["sha256"]:
                raise ValueError(f"Prepared media failed checksum verification: {filename}")
    with sqlite3.connect(f"{args.database.resolve().as_uri()}?mode=rw", uri=True) as db:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("BEGIN IMMEDIATE")
        apply(db, models, args.workbook)
        if db.execute("PRAGMA foreign_key_check").fetchall():
            raise ValueError("Database contains invalid media relations")
        if db.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise ValueError("Database integrity check failed")
    print(f"Designer selection applied to {len(models)} products")


if __name__ == "__main__":
    main()
