#!/usr/bin/env python3
"""Apply a reviewed local passport manifest to a disposable copy of the bundled Strapi seed.
Never reads credentials, connects to a service, creates products or writes the developer's live DB.
"""
import argparse, csv, hashlib, importlib.util, json, sqlite3, time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
PRODUCT="api::product.product"
COMP={
    "gallery":("catalog.product-gallery-item","components_catalog_product_gallery_items",("alt_text",),"slide_image"),
    "page_materials":("catalog.product-material-slide","components_catalog_product_material_slides",("title","lead","description"),"image"),
    "page_cover_location":("catalog.product-cover-location","components_catalog_product_cover_locations",("place","coordinates","date_time","sun_position","cover_title","location_status"),None)
}
CLIENT_SHA="c76025f59745ee26dcee2d815d5ed4e2f6c9ee21cdce97865930f60a29ff6842"
def read(path):return json.loads(Path(path).read_text(encoding="utf-8"))
def require(ok,detail):
    if not ok: raise ValueError(detail)
def rows(db,sql,*params):return [tuple(r) for r in db.execute(sql,params)]
def changes(db,table,field,kind):
    if field not in {r[1] for r in db.execute(f'pragma table_info({table})')}:
        db.execute(f'alter table {table} add column {field} {kind}')
def refs(db,entity,typ,field):
    return [v for (v,) in rows(db,'select file_id from files_related_mph where related_id=? and related_type=? and field=? order by "order",id',entity,typ,field)]
def relink(db,entity,typ,field,ids):
    if refs(db,entity,typ,field)==ids:return
    db.execute("delete from files_related_mph where related_id=? and related_type=? and field=?",(entity,typ,field))
    db.executemany('insert into files_related_mph (related_id,related_type,field,file_id,"order") values (?,?,?,?,?)',[(entity,typ,field,f,i) for i,f in enumerate(ids,1)])
def components(db,p,field):
    typ,table,columns,image=COMP[field]
    ids=rows(db,'select cmp_id,component_type from products_cmps where entity_id=? and field=? order by "order",id',p,field)
    require(all(t==typ for _,t in ids),f"Unknown component type: {field}")
    out=[]
    for cid,_ in ids:
        if field=='gallery':
            require(not refs(db,cid,typ,'slide_video') and not refs(db,cid,typ,'poster'),f'Video in gallery of {p}; review before replacing')
        val=rows(db,'select '+','.join(columns)+f' from {table} where id=?',cid);require(len(val)==1,f'Missing {field} component {cid}')
        media=refs(db,cid,typ,image) if image else [];require(len(media)<=1,f'Multiple images on component {cid}')
        out.append((cid,val[0],media))
    return out
def replace_comps(db,p,field,want):
    typ,table,cols,img=COMP[field];old=components(db,p,field)
    if [(v,m) for _,v,m in old]==want:return
    avail=list(old);keep=[]
    # Stable component IDs where possible (no unrelated file/record deletions).
    for pos,(v,media) in enumerate(want):
        match=next((x for x in avail if x[1:]==(v,media)),None)
        if match:
            avail.remove(match);cid=match[0]
        else:
            cid=db.execute(f'insert into {table} ({",".join(cols)}) values ({",".join("?"*len(cols))})',v).lastrowid
            if img:relink(db,cid,typ,img,media)
        keep.append(cid)
    db.execute('delete from products_cmps where entity_id=? and field=?',(p,field))
    db.executemany('insert into products_cmps (entity_id,cmp_id,component_type,field,"order") values (?,?,?,?,?)',[(p,c,typ,field,i) for i,c in enumerate(keep,1)])
    for cid,_,_ in avail:
        if not rows(db,"select id from products_cmps where cmp_id=? and component_type=?",cid,typ):
            db.execute("delete from files_related_mph where related_id=? and related_type=?",(cid,typ));db.execute(f'delete from {table} where id=?',(cid,))
def file_for(db,a,alt,up,checked):
    name=a['filename'];require(Path(name).name==name and Path(name).suffix.lower() in {'.png','.jpg','.jpeg','.webp','.avif'},'Unsafe media basename')
    if name not in checked:
        raw=(up/name).read_bytes()
        require(hashlib.sha256(raw).hexdigest()==a['sha256'] and len(raw)==a['sizeBytes'],f'Unverified master: {name}');checked[name]=a['sha256']
    else:require(a['sha256']==checked[name],f'Collision for {name}')
    url='/uploads/'+name; w,h=a['width'],a['height'];require(0<w<=15000 and 0<h<=15000,'Invalid dimensions')
    match=rows(db,"select id,width,height from files where url=?",url)
    if match:
        require(len(match)==1 and match[0][1:]==(w,h),f'Conflicting file metadata {url}');return match[0][0]
    ext=Path(name).suffix.lower();mime='image/'+({'.jpg':'jpeg','.jpeg':'jpeg'}.get(ext,ext[1:]))
    now=time.time_ns()//1000000;return db.execute("""insert into files (document_id,name,alternative_text,width,height,hash,ext,mime,size,url,provider,folder_path,created_at,updated_at,published_at)
                    values (?,?,?,?,?,?,?,?,?,?,'local','/',?,?,?)""",(hashlib.sha256(name.encode()).hexdigest()[:24],name,alt,w,h,Path(name).stem,ext,mime,a['sizeBytes']/1000,url,now,now,now)).lastrowid
def image_alt(product, label):
    role=label.partition(' — ')[2].strip()
    return f'{product} — {role}' if role else product
def by_url(db,name):
    found=rows(db,"select id from files where url=?",'/uploads/'+name);require(len(found)==1,f'Missing verified interior {name}');return found[0][0]
def apply(db,models,assets,up,csv_path,overrides):
    require(hashlib.sha256(csv_path.read_bytes()).hexdigest()==CLIENT_SHA,'Source client CSV changed; review its mapping')
    cpath=Path(__file__).with_name('update-catalog-from-xlsx.py')
    spec=importlib.util.spec_from_file_location('client_catalog',cpath);c=importlib.util.module_from_spec(spec);spec.loader.exec_module(c)
    data=c.read_rows(csv_path);require(len(data)==32,'Client CSV: expected 32 rows')
    active=dict(rows(db,"select document_id,slug from products where is_active=1"))
    require(len(active)==32 and len(models)==len({m["documentId"] for m in models})==29 and set(active.values())-{m['slug'] for m in models}=={'aspect','premier','relax-trend'},'Unexpected assortment')
    for m in models:require(active.get(m["documentId"])==m["slug"],f'Wrong document ID for {m["slug"]}')
    c.sync(db,data,authoritative=True,create_missing=False)
    # Explicit client decision of 2026-12-28 supersedes the old site for these two empty CSV cells.
    client_rows={c.key(row['Название']):row for row in data}
    for slug in ('orient','orient-plus'):
        old_name,existing=rows(db,'select name,cover_description from products where is_active=1 and slug=?',slug)[0]
        require(not client_rows[c.key(old_name)]['Чехол'],'A newer explicit CSV cover value requires review')
        new='Хлопковый тик, стёганный на синтепоне'
        require(existing in ('Жаккард, стёганный на синтепоне',new),f'{slug}: cover value changed since review')
        db.execute('update products set cover_description=? where slug=? and is_active=1 and cover_description is not ?',(new,slug,new))
    # No authored description exists for Aspect. Never invent product copy.
    db.execute("update products set page_description=NULL where slug='aspect' and is_active=1 and trim(page_description)='123'")
    changes(db,'products','page_characteristics_viewer_enabled','boolean not null default 0');changes(db,COMP['page_cover_location'][1],'cover_title','varchar(255)');changes(db,COMP['page_cover_location'][1],'location_status','varchar(255)')
    checked={};applied_overrides=set()
    for m in models:
        pid,pname=rows(db,"select id,name from products where document_id=? and slug=? and is_active=1",m['documentId'],m['slug'])[0]
        location=m['locationLines'];require((len(location)==4 and all(location) and ("*" in location[0])==(m['locationStatus']=='study')),'Invalid location')
        replace_comps(db,pid,'page_cover_location',[(tuple([*location,m['coverTitle'],m['locationStatus']]),[])])
        g=[]
        for filename in m['interiors']:
            fid=by_url(db,filename);alt=rows(db,"select alternative_text from files where id=?",fid)[0][0];g.append((fid,alt or pname))
        for a in m['gallery']:
            alt=image_alt(pname,a['alt']);g.append((file_for(db,assets[a['source']],alt,up,checked),alt))
        require(len(g)>0 and len({f for f,_ in g})==len(g),f'{m["slug"]}: aliased or empty gallery')
        relink(db,pid,PRODUCT,'media',[g[0][0]]);replace_comps(db,pid,'gallery',[((alt,),[fid]) for fid,alt in g[1:]])
        cuts=[file_for(db,assets[a['source']],image_alt(pname,a['alt']),up,checked) for a in m['cutaways']]
        require(len(cuts) in {0,3,4} and len(set(cuts))==len(cuts),f'{m["slug"]}: unexpected cutaway series')
        if cuts:
            relink(db,pid,PRODUCT,'page_characteristics_media',cuts)
            db.execute('update products set page_characteristics_viewer_enabled=1 where id=? and page_characteristics_viewer_enabled is not 1',(pid,))
        else:
            # Empty designer set is not permission to erase a client photo.
            require(not refs(db,pid,PRODUCT,'page_characteristics_media'),f'{m["slug"]}: cutaways empty on designer but seed has images; review')
        mats=[]
        for s in m['materials']:
            sid=m['slug']+'/'+s['id']; patch=overrides.get(sid,{});applied_overrides.update([sid] if patch else [])
            if patch.get('omit'):continue
            val=tuple(patch.get(k,s[k]) for k in ('title','lead','description'));require(all(isinstance(x,str) and x.strip() for x in val),f'Empty material {sid}')
            mats.append((val,[file_for(db,assets[s['source']],val[0],up,checked)]))
        replace_comps(db,pid,'page_materials',mats)
    require(applied_overrides==set(overrides),'Unknown material override')
    require(not rows(db,'pragma foreign_key_check') and rows(db,'pragma integrity_check')==[('ok',)],'Database integrity check failed')
def main():
    pa=argparse.ArgumentParser(description=__doc__);pa.add_argument("database",type=Path);pa.add_argument("csv",type=Path);pa.add_argument("assets",type=Path);pa.add_argument("--uploads",type=Path,default=ROOT/"strapi-catalog/public/uploads");pa.add_argument("--fixture",type=Path,default=ROOT/"scripts/fixtures/catalog-passport-content.json");pa.add_argument("--overrides",type=Path,default=ROOT/"scripts/fixtures/catalog-passport-material-decisions.json")
    a=pa.parse_args()
    require(a.database.is_file() and a.database.resolve() not in {(ROOT/'strapi-catalog'/d).resolve() for d in ('.tmp/data.db','database/seed/data.db')},'Use an isolated copy, not the live DB or tracked seed')
    models=read(a.fixture)['models'];assets=read(a.assets);assets=assets.get('assets',assets);overrides=read(a.overrides);kw=(models,assets,a.uploads,a.csv,overrides)
    with sqlite3.connect(f'{a.database.resolve().as_uri()}?mode=rw',uri=True) as db:
        db.execute('pragma foreign_keys=on');db.execute('begin immediate');apply(db,*kw)
        changes1=db.total_changes;apply(db,*kw);require(db.total_changes==changes1,'Repeated import updated content')
    print(f'29/32 passports applied; {changes1} database changes; second pass 0, integrity OK')
if __name__=='__main__':main()
