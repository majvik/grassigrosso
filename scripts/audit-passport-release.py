#!/usr/bin/env python3
"""Read-only portable asset audit. Optional --write-nul FILE outputs ONLY approved untracked upload paths for staging."""
import argparse, collections, json, os, re, subprocess
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
UP=ROOT/'strapi-catalog/public/uploads'
def read(p):return json.loads(Path(p).read_text(encoding="utf-8"))
def urls(obj):
    if isinstance(obj,dict):
        for v in obj.values():yield from urls(v)
    elif isinstance(obj,list):
        for v in obj:yield from urls(v)
    elif isinstance(obj,str):
        yield from re.findall(r'/uploads/[A-Za-z0-9_@.\-/]+',obj)
def path_of(url):
    clean=url.partition('?')[0];assert clean.startswith('/uploads/');name=clean.removeprefix('/uploads/');p=Path(name)
    assert not p.is_absolute() and '..' not in p.parts
    return UP/p
def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--write-nul',type=Path);parser.add_argument('--runtime-public',type=Path,help='Verify compact staged Strapi public directory');args=parser.parse_args()
    git=subprocess.check_output(['git','-C',str(ROOT),'ls-files','-z','strapi-catalog/public/uploads']).split(b'\0')
    tracked={ROOT/os.fsdecode(x) for x in git if x}
    refs={path_of(u) for p in (ROOT/'public').glob('*.snapshot.json') for u in urls(read(p))}
    masters=read(ROOT/'scripts/fixtures/catalog-passport-assets.json')['assets']; source={s['filename'] for s in masters.values()}
    prev=read(ROOT/'scripts/fixtures/catalog-designer-selection.json')['models']
    selected={p['assets'][role]['filename'] for p in prev for role in ('desktop','mobile')}
    all_assets=set(); selected_stems={Path(n).stem for n in source|selected}
    for ref in refs:
        if ref.name in source or ref.stem in selected_stems:
            all_assets.add(ref)
    products=read(ROOT/'public/catalog-products.snapshot.json')['items']; listing=read(ROOT/'public/catalog-products-listing.snapshot.json')['items']
    expected=set()
    def expect(m,slots):
        if not m or m.get('type')!='image':return
        path=path_of(m.get('fallbackSrc') or m['src'])
        if path.suffix=='.svg':return
        for slot in slots:
            for density in ('','@2x'):
                for fmt in ('png','webp','avif'):
                    q=UP/'responsive'/f'{path.stem}--{slot}{density}.{fmt}'
                    expected.add(q)
                    if path.stem in selected_stems:all_assets.add(q)
    for p in products:
        for role in ('Desktop','Mobile'):
            for prefix in ('pageCover','collectionPageCover'):
                expect(p.get(prefix+role),['product-cover-'+role.lower()])
        first=next((m for m in [p.get('pageCoverMobile'),p.get('pageCoverDesktop'),*p['gallery']] if m and m.get('type')=='image' and m.get('src')),None)
        expect(first,['collection-card'])
        for i,m in enumerate(p['gallery']):
            expect(m,['catalog-card','product-slider','product-slider-wide','product-fullscreen','product-fullscreen-mobile']+(['collection-card'] if i==0 else []))
        for m in p.get('pageCharacteristicsMedia',[]):expect(m,['product-characteristics','product-fullscreen','product-fullscreen-mobile'])
        for m in p.get('pageMaterials',[]):expect(m['image'],['product-material'])
    for p in listing:expect(p.get('pageCoverMobile') or p.get('pageCoverDesktop'),['catalog-card'])
    for scope,slot in [('catalog-hero','catalog-hero'),('download-catalog-slides','download-catalog')]:
        for m in read(ROOT/f'public/{scope}.snapshot.json')['slides']:expect(m,[slot])
    # Some image masters have a using-browser-format root alias referenced by the mapper.
    for n in source:
        master=UP/n;all_assets.add(master)
        if master.suffix.lower() in {'.png','.jpg','.jpeg'}:
            for ext in ('.avif','.webp'):
                path=master.with_suffix(ext)
                if path.exists():all_assets.add(path)
    required=refs|expected|all_assets;miss=[p for p in required if not p.is_file()]
    unexpected=required-tracked-all_assets
    print(f'Direct refs: {len(refs)}; responsive refs: {len(expected)}; missing {len(miss)}; unapproved untracked dependency {len(unexpected)}')
    if miss or unexpected:
        for p in sorted(set(miss)|unexpected)[:10]:print(p.relative_to(ROOT))
        raise SystemExit(1)
    if args.runtime_public:
        import hashlib
        staged=args.runtime_public.resolve()/'uploads'
        check=refs|expected|{p for p in UP.iterdir() if p.is_file()}
        for original in check:
            candidate=staged/original.relative_to(UP)
            if not candidate.is_file() or candidate.stat().st_size!=original.stat().st_size:
                raise SystemExit(f'Runtime stage missing/different: {original.relative_to(UP)}')
            if not os.path.samefile(original,candidate) and hashlib.file_digest(original.open('rb'),'sha256').digest()!=hashlib.file_digest(candidate.open('rb'),'sha256').digest():
                raise SystemExit(f'Runtime stage content mismatch: {original.relative_to(UP)}')
        print(f'Runtime stage: {len(check)} direct/derivative/master byte identities verified')
    new=sorted(all_assets-tracked)
    stats=[p.stat() for p in new]
    size=sum(s.st_size for s in stats);inodes={(s.st_dev,s.st_ino):s.st_size for s in stats}
    print(f'Approved new file paths: {len(new)}; logical {size} bytes, unique inode {sum(inodes.values())} bytes; largest {max((x.st_size for x in stats),default=0)} bytes')
    if args.write_nul:args.write_nul.write_bytes(b''.join(os.fsencode(str(p.relative_to(ROOT)))+b'\0' for p in new))
if __name__=='__main__':main()
