#!/usr/bin/env python3
"""Extract only approved product-page content from the authenticated designer export."""
import argparse, collections, hashlib, json
from pathlib import Path
from urllib.parse import urlsplit
ROOT=Path(__file__).resolve().parents[1]
def read(p): return json.loads(Path(p).read_text(encoding="utf-8"))
def local_path(part, prefix):
    path=urlsplit(part)
    if path.scheme or path.netloc or path.query or path.fragment or not path.path or part.startswith("/") or ".." in Path(part).parts:
        raise ValueError(f"Unexpected asset path: {part!r}")
    return prefix+"/"+part
def build(src, selections):
    collection={m["key"]:m for m in src["cat"]["models"]}
    docs={m["documentId"]:m for m in selections["models"]}
    assert len(collection)==len(docs)==len(src["rows"])==29
    result=[]
    for row in src["rows"]:
        m=collection[row["k"]]; base=docs[row["strapiDocumentId"]]; g=base["assets"]["gallery"]
        assert row["slug"]==base["slug"] and row["k"]==m["key"], (row["slug"],base["slug"])
        assert len(row["extra"])==len(g) and all(z["sha256"]==a["sourceSha256"] for z,a in zip(row["extra"],g))
        location=row["location"]; lines=location["lines"]
        assert len(lines)==4 and all(isinstance(s,str) and s.strip() for s in lines)
        assert location["status"] in {"passport","study"} and ("*" in lines[0])==(location["status"]=="study")
        assert location["sha256"]==row["sha256"] and location["model"]==row["model"]
        assert row["model"]==m["name"]
        assert base["label"]==("embedded" if row["tagStatus"]=="embedded" else "overlay" if row["tagDefault"] and row.get("tag") else "none"),(row["k"],row["tagStatus"],base["label"])
        def media(item): return {"source":local_path(item["url"],"choice-r01"),"alt":item["title"]}
        slides=[{"id":s["material_id"],"source":local_path(s["url"],"materials-r01"),"title":s["title"],"lead":s["description"],"description":s["story"]} for s in m["materials"]]
        result.append({"slug":base["slug"],"documentId":base["documentId"],"coverTitle":row["model"],"coverMode":base["label"],"locationStatus":location["status"],"locationLines":lines,"interiors":[a["filename"] for a in g],"gallery":[media(x) for x in m["productGallery"]],"cutaways":[media(x) for x in m["layerCrops"]],"materials":slides})
    assert len({m["slug"] for m in result})==29 and len({m["documentId"] for m in result})==29
    assert collections.Counter(x["coverMode"] for x in result)=={"none":11,"overlay":9,"embedded":9}
    assert [sum(len(x[k]) for x in result) for k in ("interiors","gallery","cutaways","materials")]==[34,106,103,165]
    return {"version":1,"models":result}
if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("source",type=Path);p.add_argument("output",type=Path);a=p.parse_args()
    o=build(read(a.source),read(ROOT/"scripts/fixtures/catalog-designer-selection.json"))
    a.output.write_text(json.dumps(o,indent=2,ensure_ascii=False)+"\n",encoding="utf-8")
    print("Validated 29 document IDs and 29 label selections; 34+106 gallery frames, 103 cutaways, 165 material slides")
