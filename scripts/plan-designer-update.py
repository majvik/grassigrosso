#!/usr/bin/env python3
"""Read-only delta for the next designer passport export; never imports or downloads."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
DEFAULT = ROOT / "scripts/fixtures/catalog-designer-update-baseline.json"

def read(p):
    return json.loads(Path(p).read_text(encoding="utf-8"))

def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                     separators=(",", ":")).encode()).hexdigest()

def safe_path(value):
    u = urlsplit(value)
    if not value or u.scheme or u.netloc or u.query or u.fragment or value.startswith("/") or ".." in PurePosixPath(value).parts:
        raise ValueError(f"Unexpected asset path: {value!r}")
    return value

def valid_hash(value):
    if value is not None and (len(value) != 64 or any(c not in "0123456789abcdef" for c in value)):
        raise ValueError("Invalid source SHA256")
    return value

def hash_index(paths):
    result = {}
    for p in paths:
        data = read(p)
        for key, value in data.get("assets", data).items():
            h = value.get("sourceSha256", value.get("sha256")) if isinstance(value, dict) else value
            if h is None: continue
            h = valid_hash(h)
            if key in result and result[key] != h:
                raise ValueError(f"Conflicting source hashes: {key}")
            result[safe_path(key)] = h
    return result

def normalize(src, hashes):
    if "models" in src and "cat" not in src:
        result={}
        for i,m in enumerate(src["models"],1):
            doc=m["documentId"]
            if doc in result:raise ValueError("Duplicate document ID")
            def ref(n):return {"path":safe_path(n),"sha256":hashes.get(n)}
            mode="embedded" if m["tagStatus"]=="embedded" else "overlay" if m["tagDefault"] and m["tag"] else "none"
            result[doc]={"slug":m["slug"],"order":i,"cover":{**ref(m["cover"]),"focus":m["settings"]["focus"],"height":m["settings"]["height"],"mode":mode,**({"tag":ref(m["tag"])} if mode=="overlay" else {})},"gallery":[ref(n) for n in m["gallery"]],"cutaways":[ref(n) for n in m["construction"]],"materials":[{"id":x["material_id"],**ref(x["url"])} for x in m["materials"]],"location":m["location"]}
        if len({m["slug"] for m in result.values()})!=len(result):raise ValueError("Duplicate slug")
        return {"version":15,"models":result}
    models = src["cat"]["models"]
    by_key = {m["key"]: m for m in models}
    if len(by_key) != len(models): raise ValueError("Duplicate designer model key")
    result = {}
    slugs = set()
    for row in src["rows"]:
        doc, slug = row["strapiDocumentId"], row["slug"]
        if not doc or not slug or doc in result or slug in slugs:
            raise ValueError("Duplicate or missing documentId/slug")
        slugs.add(slug)
        m = by_key[row["k"]]
        mode = "embedded" if row["tagStatus"] == "embedded" else "overlay" if row["tagDefault"] and row.get("tag") else "none"
        def asset(value, prefix, metadata):
            key = safe_path(prefix + "/" + safe_path(value["url"]))
            return {"path": key, "sha256": hashes.get(key), **metadata}
        cover = {"path": safe_path(row["url"]), "sha256": valid_hash(row["sha256"]),
                 "focus": row["settings"]["focus"], "dimensions": row["dims"], "mode": mode}
        if mode == "overlay":
            cover["tag"] = {"path": safe_path(row["tag"]), "sha256": valid_hash(row["tagHash"])}
        interiors = [{"path": safe_path(v["url"]), "sha256": valid_hash(v["sha256"]),
                      "focus": v["focusX"], "type": v["type"]} for v in row["extra"]]
        gallery = [asset(v, "choice-r01", {"titleDigest": digest(v["title"]),
                                            "dimensions": [v["width"],v["height"]]}) for v in m["productGallery"]]
        cutaways = [asset(v, "choice-r01", {"titleDigest": digest(v["title"]),
                                             "dimensions": [v["width"],v["height"]]}) for v in m["layerCrops"]]
        materials = [asset(v, "materials-r01", {"id": v["material_id"],
                "textDigest": digest([v["title"],v["description"],v["story"]])}) for v in m["materials"]]
        loc = row["location"]
        result[doc] = {"slug": slug, "cover": cover, "interiors": interiors, "gallery": gallery,
                       "cutaways": cutaways, "materials": materials,
                       "location": {"status": loc["status"], "linesDigest": digest(loc["lines"]),
                                    "titleDigest": digest(row["model"])},
                       "publication": {"blocked": bool(row["blocked"]), "publish": bool(row["publish"]),
                                       "status": row["status"]}}
    if len(result) != len(by_key): raise ValueError("Designer rows and model count differ")
    return {"version":1,"models":result}

def compare(old, new):
    by_old, by_new = old["models"], new["models"]
    changes, pending = [], []
    def no_hash(value):
        if isinstance(value,list): return [no_hash(x) for x in value]
        if isinstance(value,dict): return {k:no_hash(v) for k,v in value.items() if k != "sha256"}
        return value
    def missing_or_changed(a,b,unknown):
        if isinstance(b,list):
            prior = a if isinstance(a,list) else []
            # Do not short-circuit: collect every unknown byte hash, including added assets.
            return any([missing_or_changed(prior[i] if i<len(prior) else None,y,unknown)
                        for i,y in enumerate(b)])
        if isinstance(b,dict):
            changed = False
            if "sha256" in b:
                if b["sha256"] is None: unknown.add(b["path"])
                elif isinstance(a,dict) and a.get("sha256") != b["sha256"]: changed=True
            for key,value in b.items():
                if key != "sha256" and isinstance(value,(list,dict)):
                    changed = missing_or_changed(a.get(key) if isinstance(a,dict) else None,value,unknown) or changed
            return changed
        return False
    for doc in sorted(set(by_old)|set(by_new)):
        a,b = by_old.get(doc),by_new.get(doc)
        if a is None or b is None:
            changes.append({"documentId":doc,"slug":(b or a)["slug"],"roles":["new-model" if a is None else "missing-model"]})
            continue
        roles,unknown = [],set()
        for role in b:
            different = no_hash(a.get(role)) != no_hash(b[role])
            if missing_or_changed(a.get(role),b[role],unknown) or different: roles.append(role)
        if roles: changes.append({"documentId":doc,"slug":b["slug"],"roles":roles})
        if unknown: pending.append({"slug":b["slug"],"sourcePaths":sorted(unknown)})
    return {"modelsBefore":len(by_old),"modelsAfter":len(by_new),"changedModels":len(changes),
            "changes":changes,"unverifiedModels":len(pending),"unverifiedMedia":pending,
            "note":"Review only. Missing hashes do not mean unchanged; verify downloaded originals. Publication/blocked changes need human review. Never overwrite client CSV text."}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("export",type=Path)
    p.add_argument("--baseline",type=Path,default=DEFAULT)
    p.add_argument("--hash-map",type=Path,action="append",default=[],help="Fresh validated path-to-source SHA256 map (repeatable)")
    args=p.parse_args()
    print(json.dumps(compare(read(args.baseline),normalize(read(args.export),hash_index(args.hash_map))),ensure_ascii=False,indent=2))
if __name__=="__main__": main()
