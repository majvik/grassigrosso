#!/usr/bin/env node
// Prepare approved designer passport imagery without changing original bytes.
// Usage: node scripts/prepare-catalog-passport-details.mjs STAGING_DIR masters|variants|verify
// STAGING_DIR lives outside the checkout. Its packages/ directory contains the
// approved designer-manifest.json, validation-*.json, and originals/ from
// the two verified source archives. Never check this private staging data in.
// Run masters, then variants. The prepared-assets.json map stays in STAGING_DIR.
// "verify" checks all existing derivatives without modifying the files.
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
const [stagingArg, task] = process.argv.slice(2)
assert.ok(stagingArg && ['masters', 'variants', 'verify'].includes(task), 'Usage: node scripts/prepare-catalog-passport-details.mjs STAGING_DIR masters|variants|verify')
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const staging = await fs.realpath(stagingArg)
const stagingRelative = path.relative(repo, staging)
assert.ok(stagingRelative.startsWith('..' + path.sep) || stagingRelative === '..', 'Keep the private designer source staging directory outside the checkout')
const require = createRequire(path.join(repo,'package.json'))
const sharp = require('sharp')
sharp.concurrency(1)
sharp.cache({ memory: 64, files: 0, items: 32 })
const { getResponsiveRasterDimensions, resizeResponsiveRaster, writeResponsiveRaster } =
  require(path.join(repo,'strapi-catalog/src/extensions/upload/responsive-raster.js'))
const upload = path.join(repo, 'strapi-catalog/public/uploads')
const staged = path.join(staging,'packages')
const slotRegistry = new Map(JSON.parse(await fs.readFile(path.join(repo,'src/media/responsive-media-slots.json'),'utf8')).map(r=>[r.id,r]))
const manifest = path.join(staging,'prepared-assets.json')
const designs = JSON.parse(await fs.readFile(path.join(staged,'designer-manifest.json'),'utf8'))
const specs = new Map()
const gallerySlots = ['catalog-card','product-slider','product-slider-wide','product-fullscreen','product-fullscreen-mobile']
const cutawaySlots = ['product-characteristics','product-fullscreen','product-fullscreen-mobile']
function record(asset, slotSet) {
  const prior = specs.get(asset.path)
  if (prior) {
    for (const slot of slotSet) prior.slots.add(slot)
  } else specs.set(asset.path,{...asset,slots:new Set(slotSet)})
}
for (const model of Object.values(designs.models)) {
  model.products.forEach((asset,i) => record(asset,!model.interiors.length && !i ? [...gallerySlots,'collection-card'] : gallerySlots))
  model.cutaways.forEach(asset=>record(asset,cutawaySlots))
  model.materials.forEach(asset=>record(asset,['product-material']))
}
assert.equal(specs.size,233)
const hash = (buf)=>crypto.createHash('sha256').update(buf).digest('hex')
const fileHash = async p=>hash(await fs.readFile(p))
const validFilename = /^[\w.-]+$/
const raster = /\.(?:png|webp|jpe?g|avif)$/i
const formatOf = metadata=>metadata.format==='heif'&&metadata.compression==='av1'?'avif':metadata.format
const fileExists = async p=>fs.stat(p).then(s=>s.isFile(),()=>false)
const stageStat = async p=>await fs.stat(p).catch(()=>null)
const decoded = async p=>{const x=await sharp(p,{failOn:'error'}).stats();assert.ok(x.channels.length>=1,p)}
const validationFiles=(await fs.readdir(staged)).filter(n=>/^validation-.*\.json$/.test(n))
const validations=Object.assign({},...await Promise.all(validationFiles.map(async n=>JSON.parse(await fs.readFile(path.join(staged,n),'utf8')))))
assert.equal(Object.keys(validations).length, specs.size, 'Expected one verified original for each designer source path')
async function writeManifest(data,filename=manifest) {
  const tmp=filename+'.'+process.pid+'.tmp'
  await fs.writeFile(tmp,JSON.stringify(data,null,2)+'\n',{flag:'wx'})
  await fs.rename(tmp,filename)
}
let prepared=await fs.readFile(manifest,'utf8').then(JSON.parse,()=>({schema:'grassi-designer-upload-v1',assets:{}}))
if (task==='masters') {
  const wanted=new Map()
  for (const [k,v] of Object.entries(validations)) {
    assert.ok(specs.has(k),k)
    assert.match(v.sha256,/^[a-f0-9]{64}$/,k)
    if(!wanted.has(v.bytes)) wanted.set(v.bytes,new Set())
    wanted.get(v.bytes).add(v.sha256)
  }
  const availableByHash=new Map()
  const masterEntries=(await fs.readdir(upload,{withFileTypes:true})).filter(f=>f.isFile()&&raster.test(f.name)&&!/^thumbnail_|^small_|^medium_|^large_/.test(f.name))
  await Promise.all(masterEntries.map(async ({name})=>{
    if(!validFilename.test(name)) return
    const fp=path.join(upload,name)
    const s=await fs.stat(fp)
    if(!wanted.has(s.size)) return
    const ch=await fileHash(fp)
    if (wanted.get(s.size).has(ch)) {
      if(!availableByHash.has(ch)) availableByHash.set(ch,[])
      availableByHash.get(ch).push(name)
    }
  }))
  const results={}
  let reused=0,newAssets=0,bytes=0
  for (const k of Object.keys(validations).sort()) {
    const v=validations[k],spec=specs.get(k)
    const src=path.join(staged,'originals',k)
    const ext=path.extname(src).toLowerCase()
    assert.ok(raster.test(ext),k)
    const srcHash=await fileHash(src)
    assert.equal(srcHash,v.sha256,k)
    const sm=await sharp(src).metadata()
    assert.deepEqual([sm.width,sm.height,formatOf(sm)],[v.width,v.height,v.format.toLowerCase()],k)
    assert.equal((await fs.stat(src)).size,v.bytes,k)
    await decoded(src)
    let filename=availableByHash.get(srcHash)?.sort((a,b)=>a.localeCompare(b))[0]
    if (filename) reused++
    else {
      filename='designer-r01-'+(path.basename(src,ext).toLowerCase().replace(/[^a-z0-9-]/g,'-'))+'-'+srcHash.slice(0,16)+ext
      assert.ok(validFilename.test(filename),filename)
      const fp=path.join(upload,filename)
      if (await fileExists(fp)) assert.equal(await fileHash(fp),srcHash,fp)
      else await fs.copyFile(src,fp,require('node:fs').constants.COPYFILE_EXCL)
      assert.equal(await fileHash(fp),srcHash,fp)
      availableByHash.set(srcHash,[filename])
      newAssets++; bytes+=v.bytes
    }
    const before=prepared.assets[k]
    results[k]={filename,sha256:srcHash,sourceSha256:srcHash,width:sm.width,height:sm.height,sizeBytes:v.bytes,mime:ext==='.jpg'||ext==='.jpeg'?'image/jpeg':'image/'+formatOf(sm),alt:spec.title||'',url:'/uploads/'+filename,
      slots:[...spec.slots],variants:before?.filename===filename ? before.variants : []}
  }
  prepared={schema:prepared.schema,assets:results}
  await writeManifest(prepared)
  console.log(JSON.stringify({phase:task,sources:Object.keys(results).length,reused,newAssets,bytes,manifest}))
} else {
  assert.equal(Object.keys(prepared.assets).length, specs.size, 'Complete the original masters phase before generating responsive variants')
  const byFilename=new Map()
  for (const a of Object.values(prepared.assets)) {
    const e=byFilename.get(a.filename)||{...a,slots:new Set(),assets:[]}
    assert.deepEqual([a.sha256,a.width,a.height], [e.sha256,e.width,e.height],a.filename)
    a.slots.forEach(s=>e.slots.add(s)); e.assets.push(a)
    byFilename.set(a.filename,e)
  }
  const responsive=path.join(upload,'responsive')
  if(task==='variants') await fs.mkdir(responsive,{recursive:true})
  const counts={phase:task,masters:byFilename.size,variants:0,generated:0,reused:0,linked:0,bytes:0}
  const entries=byFilename.values()
  async function check(p,expected,format) {
    const m=await sharp(p,{failOn:'error'}).metadata()
    assert.deepEqual([m.width,m.height,formatOf(m)],[expected.width,expected.height,format],p)
    await decoded(p)
  }
  await Promise.all(Array.from({length:Math.max(1,Math.min(6,Number(process.env.GRASSI_IMAGE_JOBS)||4))},async()=>{
    for (const row of entries) {
      const fp=path.join(upload,row.filename)
      assert.equal(await fileHash(fp),row.sha256,fp)
      const {width,height}=row
      assert.deepEqual([width,height],await sharp(fp).metadata().then(m=>[m.width,m.height]),fp)
      const all=[]
      const rendered=new Map()
      for (const sid of row.slots) {
        const slot=slotRegistry.get(sid); assert.ok(slot,sid)
        for (const density of [1,2]) {
          const w=slot.width*density,h=slot.height*density
          const expected=getResponsiveRasterDimensions(width,height,w,h,slot.fit)
          assert.ok(expected.width<=width&&expected.height<=height,`Upscale: ${fp}/${sid}`)
          for (const format of ['avif','webp','png']) {
            const outName=path.parse(row.filename).name+'--'+sid+(density===2?'@2x':'')+'.'+format
            const out=path.join(responsive,outName)
            const effective=width===height&&expected.width===expected.height ? 'square' : slot.fit
            const cacheKey=[expected.width,expected.height,effective,format].join('/')
            if (await fileExists(out)) {
              await check(out,expected,format)
              counts.reused++
            } else {
              assert.equal(task,'variants',`Missing ${out}`)
              if (rendered.has(cacheKey)) {
                await fs.link(rendered.get(cacheKey),out)
                counts.linked++
              } else {
                const pipeline=resizeResponsiveRaster(sharp(fp),width,height,w,h,slot.fit)
                if (format==='png') await writeResponsiveRaster(pipeline,format,out)
                else {
                  const tmp=out+'.'+process.pid+'.tmp'
                  if (format==='avif') pipeline.avif({quality:85,chromaSubsampling:'4:4:4',effort:2})
                  else pipeline.webp({quality:92,effort:3})
                  await pipeline.toFile(tmp)
                  await fs.rename(tmp,out)
                }
                counts.generated++
              }
              await check(out,expected,format)
            }
            rendered.set(cacheKey,out)
            const sizeBytes=(await fs.stat(out)).size
            counts.variants++;counts.bytes+=sizeBytes
            all.push({filename:'responsive/'+outName,...expected,sizeBytes,format,density,slot:sid})
          }
        }
      }
      for(const rowAsset of row.assets) {
        const relevant=all.filter(x=>rowAsset.slots.includes(x.slot))
        if (task==='verify') assert.deepEqual(rowAsset.variants,relevant,rowAsset.filename)
        else rowAsset.variants=relevant
      }
    }
  }))
  if (task==='variants') await writeManifest(prepared)
  console.log(JSON.stringify({...counts,sources:Object.keys(prepared.assets).length,manifest}))
}
