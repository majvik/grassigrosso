#!/usr/bin/env node
// Verify actual pixels, not just CSS object-fit. The original exporter generated
// a #efefef matte around the nine photographs with an embedded brand tag.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
const root = new URL('../', import.meta.url)
const load = name => fs.readFile(new URL(`scripts/fixtures/${name}.json`,root),'utf8').then(JSON.parse)
const [media,selection] = await Promise.all(['catalog-designer-media','catalog-designer-selection'].map(load))
const chosen = new Map(selection.models.map(p=>[p.slug,p]))
const uploads = new URL('strapi-catalog/public/uploads/',root)
let checked=0
for(const row of media.models){
  const select=chosen.get(row.slug)
  if(select.label==='embedded') assert.ok(select.cover.tagBounds,`${row.slug}: no measured embedded label bounds`)
  for(const [role,a] of [['desktop',row.coverDesktop],['mobile',row.coverMobile]]){
    const names=[a.filename,...a.variants.map(x=>x.filename)]
    if(role==='mobile') for(const density of ['','@2x']) for(const ext of ['webp','avif','png']) names.push(`responsive/${path.parse(a.filename).name}--catalog-card${density}.${ext}`)
    for(const n of names){
      const {data,info:{width:w,height:h,channels:c}}=await sharp(new URL(n,uploads).pathname).removeAlpha().raw().toBuffer({resolveWithObject:true})
      const pixel=(x,y)=>{const i=(y*w+x)*c;return [0,1,2].every(k=>Math.abs(data[i+k]-239)<=5)}
      const ys=[.2,.35,.5,.65,.8].map(x=>Math.floor(h*x)),xs=[.2,.35,.5,.65,.8].map(x=>Math.floor(w*x))
      const run=(len,f,rev=false)=>{let i=0;while(i<len&&f(rev?len-1-i:i))i++;return i}
      const col=x=>ys.every(y=>pixel(x,y)), line=y=>xs.every(x=>pixel(x,y))
      const v=[run(w,col),run(w,col,true),run(h,line),run(h,line,true)]
      assert.ok(!(Math.min(v[0],v[1])>w*.035||Math.min(v[2],v[3])>h*.035),`${row.slug} ${role} ${n}: opposing matte borders ${v}`)
      checked++
    }
  }
}
console.log(`Checked ${checked} real cover and listing image files across all 29 designer products; no opposing matte borders.`)
