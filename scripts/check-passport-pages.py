#!/usr/bin/env python3
"""Compare the release's actual API JSON (or checked-in fallback) to every approved source relation."""
import argparse, csv, hashlib, json, re
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def read(p):return json.loads(Path(p).read_text(encoding="utf-8"))
def media(p):return p.get("fallbackSrc") or p.get("src")
def verify(feed,models,assets,overrides,client=None):
    assert feed.get("source")=="strapi-catalog-feed",feed.get("source")
    products={p["slug"]:p for p in feed["items"]}; assert len(products)==len(feed["items"])==30
    assert set(products)-{m["slug"] for m in models}==set()
    known=read(ROOT/"scripts/fixtures/catalog-designer-selection.json")["models"]
    covers={m['slug']:m for m in known}; counts=dict(covers=0,gallery=0,cutaways=0,materials=0,location=0)
    for m in models:
        slug=m["slug"];p=products[slug]; assert p["strapiDocumentId"]==m["documentId"]
        loc=p.get("pageCoverLocation") or {}
        assert [loc.get(k) for k in ("place","coordinates","dateTime","sunPosition")]==m["locationLines"], f'{slug}: authored location lines absent/different'
        assert (loc.get("coverTitle"),loc.get("locationStatus"))==(m["coverTitle"],m["locationStatus"]),slug
        counts["location"]+=1
        for role,field in [('desktop','pageCoverDesktop'),('mobile','pageCoverMobile')]:
            assert media(p[field])=='/uploads/'+covers[slug]['assets'][role]['filename'],(slug,role)
            counts['covers']+=1
        want=['/uploads/'+n for n in m['interiors']]+['/uploads/'+assets[a['source']]['filename'] for a in m['gallery']]
        assert [media(a) for a in p['gallery']]==want,(slug,'gallery source or order');counts['gallery']+=len(want)
        cuts=['/uploads/'+assets[a['source']]['filename'] for a in m['cutaways']]
        assert [media(a) for a in p["pageCharacteristicsMedia"]]==cuts,(slug,'cutaway source or order')
        assert bool(p["pageCharacteristicsViewerEnabled"])==(len(cuts)>1),(slug,'viewer');counts['cutaways']+=len(cuts)
        mats=[]
        for s in m['materials']:
            decision=overrides.get(slug+'/'+s['id'],{})
            if decision.get('omit'):continue
            mats.append(('/uploads/'+assets[s['source']]['filename'],*[decision.get(f,s[f]) for f in ('title','lead','description')]))
        actual=[(media(a['image']),a['title'],a['lead'],a['description']) for a in p['pageMaterials']]
        assert actual==mats,(slug,'material source/content/order');counts['materials']+=len(mats)
    for slug in ['imperio','elio','relax-plus']:
        assert products[slug]['features']==['edgeSupport'] and products[slug]['firmness']=='dualFirmness',(slug,"client feature list must not be inferred from firmness")
    assert not ({'aspect','premier'} & products.keys()), 'Hidden records must not leak'
    for slug in ['orient','orient-plus']:
        assert products[slug]['coverDescription']=='Хлопковый тик, стёганный на синтепоне'
    assert products['hard-format']['mattressType']=='nospring' and 'Пружинный' not in products['hard-format']['tags']
    assert products['premier-lux']['firmness']=='medium' and 'Жесткий' not in products['premier-lux']['tags']
    assert counts['covers']==60 and counts['gallery']==120 and counts['cutaways']==105 and counts['location']==30 and counts['materials']==172,counts
    if client:
        with open(client,encoding='utf-8-sig',newline='') as f:raw=list(csv.reader(f))
        columns=raw[3]; table=[dict(zip(columns,x)) for x in raw[4:] if x and x[0].strip()]
        norm=lambda x: ' '.join(x.casefold().replace('ё','е').split())
        byname={norm(p['name']):p for p in products.values()}
        assert len(table)==32 and len(byname)==30
        n=0
        for row in table:
            p=byname.get(norm(row['Название']))
            if p is None:continue
            for ck,pk in [('Чехол','coverDescription'),('Описание товара','pageDescription'),('Состав и слои','layersCatalog')]:
                if row[ck].strip():
                    left=row[ck].strip();right=p[pk]
                    if ck=='Чехол':left=' '.join(left.split())
                    assert left==right,(p['slug'],ck)
                    n+=1
            for ck,pk in [('Высота, см','heightCm'),('Максимальная нагрузка, кг','maxLoadKg'),('Жесткость стороны 1 (1–10)','firmnessSide1'),('Жесткость стороны 2 (1–10)','firmnessSide2')]:
                if row[ck].strip():
                    assert float(row[ck])==p[pk],(p['slug'],ck)
                    n+=1
        print(f'{n} directly comparable nonempty client text/number cells matched.')
    print('Verified 30 active products and exact, ordered source bindings:',counts)
if __name__=="__main__":
    pa=argparse.ArgumentParser();pa.add_argument("json",nargs="?",default=ROOT/"public/catalog-products.snapshot.json");pa.add_argument('--csv',type=Path);a=pa.parse_args()
    verify(read(a.json),read(ROOT/"scripts/fixtures/catalog-passport-content.json")["models"],read(ROOT/"scripts/fixtures/catalog-passport-assets.json")['assets'],read(ROOT/"scripts/fixtures/catalog-passport-material-decisions.json"),a.csv)
