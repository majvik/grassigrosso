import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { startCatalogChromeSession, cleanupChromeSession, delay } from './lib/catalog-chrome-session.mjs'
const base=process.env.CATALOG_UI_BASE_URL||'http://127.0.0.1:18622'
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(base),'Use isolated loopback preview')
const products=JSON.parse(await fs.readFile('public/catalog-products.snapshot.json','utf8')).items
const standard=['140x190','140x200','160x190','160x200','180x190','180x200']
const session=await startCatalogChromeSession('about:blank','')
let count=0
try{
 const {cdp}=session
 for(const p of products){
  const expected=(p.sizes?.length?p.sizes:standard).map(s=>String(s).replace(/[×х]/g,'x').replace(/\s/g,'')),fallback=!p.sizes?.length
  await cdp.send('Page.navigate',{url:base+'/catalog?product='+p.slug})
  for(let i=0;i<180;i++){
   if(await cdp.evaluate(`location.search===${JSON.stringify('?product='+p.slug)} && !!document.querySelector('[data-product-info-band]') && !!document.querySelector('[data-product-media-stage] img')`).catch(()=>false))break
   if(i===179)throw Error('Product unavailable: '+p.slug);await delay(60)
  }
  for(const width of [390,1900]){
   await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:960,deviceScaleFactor:1,mobile:false})
   const metrics=await cdp.evaluate(`(async()=>{await document.fonts.ready;const b=document.querySelector('[data-product-info-band]'),g=b.querySelector('[data-size-source]')||b.querySelector('[aria-label="Доступные размеры матраса"]');return {source:g?.dataset.sizeSource,values:[...g?.children||[]].map(c=>c.textContent.trim().replace(/\\s/g,'').replace('×','x')),height:g?.getBoundingClientRect().height||0,overflow:[...g?.children||[]].some(c=>c.scrollWidth>c.clientWidth+1),note:!!b.querySelector('[data-standard-size-note]'),label:g?.getAttribute('aria-label')}})()`)
   assert.deepEqual(metrics.values,expected,p.slug+'@'+width+' visible size cards')
   assert(metrics.height>0&&!metrics.overflow,p.slug+'@'+width+' grid visible without overflow')
   assert.equal(metrics.source,fallback?'standard':'product',p.slug+' size source')
   assert.equal(metrics.note,fallback,p.slug+' unconfirmed fallback notice')
   count++
  }
 }
 console.log('Product size cards PASS:',count)
}finally{cleanupChromeSession(session)}
