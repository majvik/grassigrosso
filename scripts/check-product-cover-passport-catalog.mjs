// Local end-to-end gate: compare every product route to its independently supplied designer export.
// Usage: node scripts/check-product-cover-passport-catalog.mjs http://127.0.0.1:5174 /path/to/designer-current.json
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { startCatalogChromeSession, cleanupChromeSession, delay } from './lib/catalog-chrome-session.mjs'

const [origin, sourcePath] = process.argv.slice(2)
assert(origin && sourcePath && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin), 'Provide a local preview origin and the approved source export')
const [source, res] = await Promise.all([fs.readFile(sourcePath,'utf8').then(JSON.parse), fetch(origin+'/api/catalog/products')])
assert.equal(res.status,200)
const {items} = await res.json()
const records = new Map(source.models.map(row => [row.documentId,{...row,model:row.name,location:{...row.location,lines: row.location.status==='study' && !row.location.lines[0].includes('*') ? [row.location.lines[0]+' *',...row.location.lines.slice(1)] : row.location.lines}}]))
const {models: approvedMedia} = JSON.parse(await fs.readFile(new URL('./fixtures/catalog-designer-media.json',import.meta.url),'utf8'))
const coverById = new Map(approvedMedia.map(row => [row.documentId, '/uploads/'+row.coverDesktop.filename]))
const firstBySlug = new Map(items.map(item => {
  const first = item.gallery?.find(media => media.src)
  const expected = coverById.get(item.strapiDocumentId) || first?.fallbackSrc || first?.src || item.imageUrl
  return [item.slug, new URL(expected,origin).pathname]
}))
assert.equal(records.size,30)
assert.equal(items.length,30)
function expectedCharacteristics(item){
  const authored=(item.pageCharacteristicsMedia||[]).filter(m=>m.src||m.fallbackSrc)
  if(authored.length)return {source:'authored',media:authored}
  const paths=new Set(), media=[], gallery=(item.gallery||[]).filter(m=>m.type==='image'&&(m.src||m.fallbackSrc)), materials=(item.pageMaterials||[]).map(x=>x.image).filter(m=>m?.type==='image'&&(m.src||m.fallbackSrc))
  for(let i=0;i<Math.max(gallery.length,materials.length)&&media.length<4;i++){for(const m of [gallery[i],materials[i]]){if(!m||media.length===4)continue;const key=new URL(m.fallbackSrc||m.src,origin).pathname;if(!paths.has(key)){paths.add(key);media.push(m)}}}
  return {source:'fallback',media}
}
let reviewed=0
const sessions=[]
try {
  const session=await startCatalogChromeSession('about:blank','')
  sessions.push(session)
  const {cdp}=session
  await cdp.send('Network.enable')
  await cdp.send('Network.setBlockedURLs',{urls:['https://*','http://mc.yandex.*']})
  let errors=[]
  session.socket.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.method==='Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); if(m.method==='Network.responseReceived' && m.params.response.status>=400){const u=new URL(m.params.response.url);if(u.hostname==='127.0.0.1')errors.push(m.params.response.status+' '+u.pathname.slice(0,120))}})
  for(const width of [390,1900]) {
    await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:960,deviceScaleFactor:1,mobile:false})
    for(const product of items){
      errors=[]
      const truth=records.get(product.strapiDocumentId)
      const title=truth?.model||product.name
      const query='?product='+encodeURIComponent(product.slug)
      await cdp.send('Page.navigate',{url:origin+'/catalog'+query})
      let ready=false
      for(let i=0;i<350 && !ready;i++){
        await delay(50);ready=await cdp.evaluate(`location.search===${JSON.stringify(query)} && !!document.querySelector('[data-product-cover-title] text')`).catch(()=>false)
      }
      if(!ready){const page=await cdp.evaluate("({url:location.href,title:document.title,body:document.body?.dataset.page,visible:document.body?.innerText.slice(0,100)})");throw Error(product.slug+' did not render '+JSON.stringify({page,errors:errors.slice(0,4)}))}
      const d=await cdp.evaluate(`(async()=>{
        await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
        const hero=document.querySelector('[data-product-cover-image]'),t=hero.querySelector('[data-product-cover-title] text'),g=hero.querySelector('[data-product-cover-location]')
        const a=t.getBoundingClientRect(),b=g?.getBoundingClientRect(),h=hero.getBoundingClientRect()
        const band=document.querySelector('[data-product-info-band]'); const grid=band.querySelector('figure[data-media-count]'); const images=band.querySelectorAll('figure img').length
        const related=[...document.querySelectorAll('[data-related-collection] article')].map(card => {
          const a=card.querySelector('a[href*="?product="]'),img=a?.querySelector('img')
          return {slug:new URL(a.href).searchParams.get('product'),original:img?.dataset.originalSrc?new URL(img.dataset.originalSrc,location.href).pathname:'',images:a.querySelectorAll('img').length,slot:a.querySelector('picture')?.dataset.mediaSlot,sizes:img?.getAttribute('sizes'),fit:img&&getComputedStyle(img).objectFit,slider:!!card.querySelector('[data-catalog-gallery-dot],[data-catalog-gallery-slide],video')}
        })
        return {characteristicsSource:grid?.dataset.mediaSource,characteristicsUrls:[...band.querySelectorAll('figure img')].map(img=>new URL(img.dataset.originalSrc,location.href).pathname),blur:!!hero.querySelector('[data-product-cover-blur]'),blurOutsideHero:document.querySelectorAll('[data-product-cover-blur]').length,related,images,buttons:band.querySelectorAll('[data-product-characteristics-gallery-trigger]').length,grid:!!grid,columns:getComputedStyle(band).gridTemplateColumns.split(' ').length,title:t.textContent,lines:[...(g?.querySelectorAll('p > span')||[])].map(el=>el.textContent),reason:g?.title,geometry:a.width>0 && a.left>=h.left-1 && a.right<=h.right+1 && a.top>=h.top-1 && a.bottom<=h.bottom+1 && (!b||(b.right<=h.right+1 && b.bottom<=h.bottom+1 && (a.right+5<=b.left || a.bottom+5<=b.top))),hasOrphan:!!g&&!g.textContent.trim()}
      })()`)
      const label=product.slug+'@'+width
      if (width===390 && product.slug==='sky-foam') {
        // Pin the reviewed mobile crop: the embedded label must not drift out of frame.
        const url=await cdp.evaluate(`document.querySelector('[data-product-cover-image] picture img')?.currentSrc`)
        assert(url?.includes('--product-cover-mobile'),label+' reviewed mobile image')
        const filename=new URL(url,origin).pathname.replace('/uploads/','')
        const approved=approvedMedia.find(p=>p.slug==='sky-foam').coverDesktop.variants.find(v=>v.filename===filename)
        assert(approved?.sha256,label+' crop reference')
        const response=await fetch(url);assert(response.ok,label+' crop response')
        assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'),approved.sha256,label+' reviewed crop identity')
      }
      assert.equal(d.title,title,label+' name')
      assert.equal(d.blur,product.pageCoverMuted===true && width>900,label+' desktop-only CMS blur flag')
      assert.equal(d.blurOutsideHero,d.blur?1:0,label+' hero-only effect')
      for(const card of d.related){assert.equal(card.original,firstBySlug.get(card.slug),label+' related '+card.slug+' first catalogue frame');assert.equal(card.images,1,label+' related image count');assert.equal(card.fit,'cover',label+' related coverage');assert.equal(card.slot,'collection-card',label+' related high-resolution slot');assert.ok(card.sizes,label+' related responsive width descriptors');assert.equal(card.slider,false,label+' related slider') }
      const selection=expectedCharacteristics(product),expected=selection.media.length
      assert.equal(d.images,expected,label+' characteristics photographs')
      if(expected){assert.equal(d.characteristicsSource,selection.source,label+' source type');assert.deepEqual(d.characteristicsUrls,selection.media.map(m=>new URL(m.fallbackSrc||m.src,origin).pathname),label+' exact own photographs')}
      if(selection.source==='fallback')assert(expected<=4,label+' fallback limit')
      assert.equal(d.grid,expected>0,label+' empty figure')
      if(!expected){assert.equal(d.buttons,0,label+' fake viewer');assert.equal(d.columns,1,label+' empty column')}
      assert.equal(d.hasOrphan,false,label+' empty map indicator')
      assert.deepEqual(d.lines,truth?.location.lines||[],label+' authored location metadata')
      assert(d.geometry,label+' overlapping/clipped captions')
      if(truth){assert.equal(d.reason,truth.location.status==='study'?'Предложенная локация и свет':'Из паспорта интерьера',label);reviewed++}
    }
  }
  assert.equal(reviewed,60)
  console.log('Verified 30 live local product routes × 390/1900 px: 30 exact named passports, all real cutaways, no empty gallery or column, no blank pins, overlaps or cropped titles, static related covers identical to listing.')
} finally {for(const session of sessions)cleanupChromeSession(session)}
