#!/usr/bin/env node
// Runtime packaging only. All CMS originals, all related (also hidden) records,
// all current snapshot image families and explicitly requested derivatives survive.
// Obsolete unassigned library derivatives stay in Git/local development, not the image.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import Database from 'better-sqlite3'

const root = path.resolve(process.argv[2] || '.')
const out = path.resolve(process.argv[3] || '/app/runtime-public')
const source = path.join(root,'strapi-catalog/public')
if (out === source || out.startsWith(source + path.sep) || fs.existsSync(out)) throw Error('Use a new separate runtime-public destination')
const linked = new Set(), exact = new Set()
function urls(value) {
  return [...String(value ?? '').matchAll(/\/uploads\/[A-Za-z0-9_@.\-/]+/g)].map(m=>m[0].slice('/uploads/'.length))
}
function add(value, family) {
  for(const name of urls(value)){
    if(name.split('/').includes('..'))throw Error(`Unsafe media URL ${name}`)
    exact.add(name)
    if(family)linked.add(path.parse(path.basename(name)).name.split('--')[0])
  }
}
const db = new Database(path.join(root,'strapi-catalog/database/seed/data.db'),{readonly:true,fileMustExist:true})
try {
  const rows=db.prepare('select distinct f.url, f.formats from files f join files_related_mph l on l.file_id=f.id').all()
  if(!rows.length)throw Error('Empty CMS media relations')
  for(const row of rows){add(row.url,true);add(row.formats,true)}
  // Unassigned media files remain selectable in Admin. Preserve originals,
  // thumbnail formats and any explicitly stored derivative URL.
  for(const row of db.prepare('select url,formats from files').all()){add(row.url,false);add(row.formats,false)}
} finally { db.close() }
for(const name of fs.readdirSync(path.join(root,'public')).filter(n=>n.endsWith('.snapshot.json'))){add(fs.readFileSync(path.join(root,'public',name),'utf8'),true)}
function scanCode(dir){for(const x of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,x.name);if(x.isDirectory())scanCode(p);else if(x.isFile()&&/\.(?:ts|tsx|js|mjs|cjs|css|html|json)$/.test(x.name))add(fs.readFileSync(p,'utf8'),true)}}
scanCode(path.join(root,'src'))
// Fail closed if a .dockerignore rule or future catalogue edit drops an active
// source/variant. This is the runtime asset contract, independent of git state.
const must = new Set()
const snapshot = name => JSON.parse(fs.readFileSync(path.join(root,'public',`${name}.snapshot.json`),'utf8'))
for(const name of fs.readdirSync(path.join(root,'public')).filter(n=>n.endsWith('.snapshot.json'))){for(const url of urls(fs.readFileSync(path.join(root,'public',name),'utf8')))must.add(url)}
function expect(media, slots){
  if(!media || media.type!=='image')return
  const file=urls(media.fallbackSrc||media.src)[0]
  if(!file || file.endsWith('.svg'))return
  const basename=path.parse(path.basename(file)).name
  for(const slot of slots)for(const d of ['','@2x'])for(const ext of ['png','webp','avif'])must.add(`responsive/${basename}--${slot}${d}.${ext}`)
}
for(const product of snapshot('catalog-products').items){
  for(const role of ['Desktop','Mobile'])for(const prefix of ['pageCover','collectionPageCover'])expect(product[prefix+role],[`product-cover-${role.toLowerCase()}`])
  for(const [i,m] of product.gallery.entries())expect(m,['catalog-card','product-slider','product-slider-wide','product-fullscreen','product-fullscreen-mobile',...(i===0?['collection-card']:[])])
  const first=[product.pageCoverMobile,product.pageCoverDesktop,...product.gallery].find(m=>m?.type==='image'&&m.src)
  expect(first,['catalog-card','collection-card'])
  for(const m of product.pageCharacteristicsMedia||[])expect(m,['product-characteristics','product-fullscreen','product-fullscreen-mobile'])
  for(const m of product.pageMaterials||[])expect(m.image,['product-material'])
}
for(const [scope,slot] of [['catalog-hero','catalog-hero'],['download-catalog-slides','download-catalog']])for(const m of snapshot(scope).slides)expect(m,[slot])
for(const name of must){const p=path.join(source,'uploads',name);if(!fs.existsSync(p)||!fs.statSync(p).isFile())throw Error(`Missing active runtime asset (check Docker ignore): ${name}`)}
// Older CMS library URLs may not exist in the active checkout (historical orphan
// rows); only linked/public exact paths are checked by the separate release gate.
fs.mkdirSync(out,{recursive:true})
let retained=0,omitted=0,logical=0,unique=0,omittedBytes=0
const hashes=new Map()
function visit(dir){for(const x of fs.readdirSync(dir,{withFileTypes:true})){
  const p=path.join(dir,x.name),rel=path.relative(source,p),target=path.join(out,rel)
  if(x.isDirectory()){fs.mkdirSync(target,{recursive:true});visit(p);continue}
  if(!x.isFile())throw Error(`Unexpected non-file in Strapi public: ${rel}`)
  const size=fs.statSync(p).size
  if(rel.startsWith(`uploads${path.sep}responsive${path.sep}`)){
    const name=rel.slice(`uploads${path.sep}`.length).split(path.sep).join('/')
    const stem=path.basename(rel).split('--')[0]
    if(!linked.has(stem)&&!exact.has(name)){omitted++;omittedBytes+=size;continue}
  }
  const digest=createHash('sha256').update(fs.readFileSync(p)).digest('hex')
  // Hardlinks keep the staging tree compact; exporters may materialize each name.
  // Only immutable responsive derivatives share a cross-name inode. CMS original
  // files retain independent paths; responsive-upload replaces derivatives atomically.
  const derivative=rel.startsWith(`uploads${path.sep}responsive${path.sep}`)
  const canonical=derivative?hashes.get(digest):undefined
  try {fs.linkSync(canonical||p,target)} catch(e){if(e.code!=='EXDEV')throw e;fs.copyFileSync(canonical||p,target)}
  if(!canonical){if(derivative)hashes.set(digest,target);unique+=size}
  retained++;logical+=size
}}
visit(source)
for(const name of must)if(!fs.existsSync(path.join(out,'uploads',name)))throw Error(`Runtime public omitted active asset: ${name}`)
const report={retained,omitted,logicalBytes:logical,uniqueBytes:unique,omittedBytes,linkedFamilies:linked.size,requiredAssets:must.size}
console.log('[runtime-public]',JSON.stringify(report))
