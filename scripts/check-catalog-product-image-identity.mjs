import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

const api = process.env.CATALOG_API_BASE_URL
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'))
async function feed(list = false) {
  if (!api) return read(`public/catalog-products${list?'-listing':''}.snapshot.json`)
  const u = new URL('/api/catalog/products',api)
  if (list) u.searchParams.set('view','listing')
  const resp = await fetch(u); assert(resp.ok,u.href); return resp.json()
}
const [full,listing,source,original,assets,other] = await Promise.all([
  feed(),feed(true),read('scripts/fixtures/catalog-passport-content.json'),
  read('scripts/fixtures/catalog-designer-selection.json'),
  read('scripts/fixtures/catalog-passport-assets.json'),read('scripts/fixtures/catalog-passport-preserved-gallery.json'),
])
const records = new Map(original.models.map(m=>[m.documentId,m]))
const expected = new Map(source.models.map(m=>{
  const prior=records.get(m.documentId); assert.equal(prior.slug,m.slug)
  return [m.slug,{documentId:m.documentId,desktop:prior.assets.desktop,mobile:prior.assets.mobile,
    gallery:[...prior.assets.gallery,...m.gallery.map(i=>assets.assets[i.source])]}]
}))
for (const [slug,p] of Object.entries(other)) { assert(!expected.has(slug));expected.set(slug,p) }
const card = new Map(listing.items.map(x=>[x.slug,x]))
assert.equal(expected.size,30);assert.equal(full.items.length,30);assert.equal(card.size,30)
const digest = data=>crypto.createHash('sha256').update(data).digest('hex')
const fileURL = m=>m?.fallbackSrc||m?.src||null
const pixels = new Map(); const claims=new Map();const allSlugs=new Set(full.items.map(x=>x.slug));assert.deepEqual(allSlugs,new Set(expected.keys()))
let slots=0
for (const p of full.items) {
  const x = expected.get(p.slug)
  assert.equal(p.strapiDocumentId,x.documentId,p.slug)
  assert.deepEqual(card.get(p.slug).gallery.map(fileURL),p.gallery.map(fileURL),p.slug+' complete list gallery')
  for (const k of ['pageCoverMobile','pageCoverDesktop']) assert.equal(fileURL(card.get(p.slug)[k]),fileURL(p[k]),p.slug+' displayed cover candidate')
  assert.equal(p.gallery.length,x.gallery.length,p.slug)
  const pairs=[['desktop',p.pageCoverDesktop,x.desktop],['mobile',p.pageCoverMobile,x.mobile],
    ...p.gallery.map((g,i)=>['gallery',g,x.gallery[i]])]
  for(const [role,actual,declared] of pairs){
    if (!declared){assert.equal(fileURL(actual),null,p.slug+' '+role);continue}
    const u=fileURL(actual);assert.equal(u,'/uploads/'+declared.filename,p.slug+' '+role)
    let record=pixels.get(u)
    if(!record){
      const f=path.join('strapi-catalog/public/uploads',declared.filename)
      const bytes=await fs.readFile(f)
      const decoded=await sharp(bytes).ensureAlpha().raw().toBuffer({resolveWithObject:true})
      record={file:digest(bytes),pixel:`${decoded.info.width}x${decoded.info.height}:${digest(decoded.data)}`}
      pixels.set(u,record)
    }
    assert.equal(record.file,declared.sha256,p.slug+' authenticated file identity')
    const k=role+':'+record.pixel, prior=claims.get(k)
    if (prior && prior.slug!==p.slug) {
      // Only a byte-identical image explicitly referenced by BOTH source models may be shared.
      assert.equal(role,'gallery',`Duplicate ${role}: ${prior.slug} and ${p.slug}`)
      assert.equal(prior.sha,declared.sha256,`Unauthorised duplicate: ${prior.slug} and ${p.slug}`)
    } else claims.set(k,{slug:p.slug,sha:declared.sha256})
    slots++
  }
}
console.log(`Verified ${slots} assigned gallery/cover positions on all 30 models against source files, exact SHA256 and decoded identities.`)
