// Real product entry / actual React components. The HTTP fixture exercises CMS changes without editing any database.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import { startCatalogChromeSession, cleanupChromeSession, delay } from './lib/catalog-chrome-session.mjs'

process.env.CATALOG_CHROME_WEBGL = '1'
const feed = JSON.parse(await fs.readFile('public/catalog-products.snapshot.json', 'utf8'))
const bySlug = Object.fromEntries(feed.items.map(p => [p.slug, p]))
const loc = {coverTitle:'Balance',place:'Валенсия, Испания *',coordinates:'39,4699° N  ·  0,3763° W',dateTime:'15.09.2026  ·  09:20 CEST  ·  UTC+2',sunPosition:'Азимут 100,9°  ·  Высота 18,1°',locationStatus:'study'}
bySlug.balance.pageCoverLocation = loc
bySlug.balance.pageCoverMuted = true
bySlug['balance-comfort'].pageCoverMuted = false
bySlug['balance-comfort'].pageCoverLocation = {...loc, coverTitle:'Balance Comfort',place:'Другое место',locationStatus:'passport'}
bySlug.aspect.pageCoverLocation = {place:'  ',coordinates:'',dateTime:null}
bySlug.aspect.gallery=[];bySlug.aspect.pageMaterials=[];bySlug.aspect.pageCharacteristicsMedia=[]
bySlug.balance.pageCharacteristicsMedia = ['a','b','c'].map(alt=>({...bySlug.balance.gallery[0], src:bySlug.balance.gallery[0].src+'?frame='+alt, fallbackSrc:bySlug.balance.gallery[0].src+'?frame='+alt,alt}))
bySlug.balance.pageCharacteristicsViewerEnabled = true
const temporaryCache = await fs.mkdtemp(path.join(os.tmpdir(),'grass-cover-vite-'))
const server = await createServer({cacheDir:temporaryCache,logLevel:'silent',server:{host:'127.0.0.1',port:0,open:false,watch:null,hmr:false},plugins:[{
  name:'test-passport-fixture',enforce:'pre',configureServer(s){s.middlewares.use((req,res,next)=>{
    const u=req.url?.split('?')[0]; if(u!=='/api/catalog/products' && u!=='/catalog-products.snapshot.json')return next()
    res.setHeader('content-type','application/json'); res.end(JSON.stringify(feed))
  })}
}]})
let session
try {
  await server.listen()
  const origin=`http://127.0.0.1:${server.httpServer.address().port}`
  session=await startCatalogChromeSession('about:blank','')
  const {cdp}=session
  await cdp.send('Network.enable')
  await cdp.send('Network.setBlockedURLs',{urls:['https://*','http://mc.yandex.*']})
  for (const width of [320,390,768,1280,1900]) {
    await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false})
    for (const [slug,expectedTitle] of [['balance','Balance'],['balance-comfort','Balance Comfort'],['aspect',bySlug.aspect.name]]) {
      await cdp.send('Page.navigate',{url:`${origin}/catalog?product=${slug}`})
      let ready=false
      for(let i=0;i<350 && !ready;i++){await delay(60);ready=await cdp.evaluate(`location.search===${JSON.stringify('?product='+slug)} && !!document.querySelector('[data-product-cover-image]')`).catch(()=>false)}
      assert(ready,slug+' React route did not mount')
      const d=await cdp.evaluate(`(async()=>{
        await document.fonts.ready; await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
        const hero=document.querySelector('[data-product-cover-image]'), title=hero.querySelector('[data-product-cover-title]'), pin=hero.querySelector('[data-product-cover-location]'), text=title?.querySelector('text')
        function rect(el){const b=el?.getBoundingClientRect();return b?[b.left,b.top,b.right,b.bottom]:null}
        const cards=[...document.querySelectorAll('[data-product-characteristics-gallery-trigger]')]
        const blur=hero.querySelector('[data-product-cover-blur]'),photo=hero.querySelector('[data-product-cover-media]'); const bstyle=blur&&getComputedStyle(blur)
        const effect={present:!!blur,photoFilter:getComputedStyle(photo).filter,ready:blur?.dataset.coverFluidReady,frame:blur?.dataset.fluidFrame,background:bstyle?.backgroundColor,pointer:bstyle?.pointerEvents,titleFilter:getComputedStyle(title).filter,otherEffects:document.querySelectorAll('[data-product-cover-blur]').length}

        return {effect,name:text?.textContent,pin:pin?.textContent?.trim(),reason:pin?.getAttribute('title'), shade:getComputedStyle(hero,'::after').backgroundColor, ink:getComputedStyle(title).color,hero:rect(hero),t:rect(text),g:rect(pin),visuals:[...document.querySelectorAll('[data-product-info-band] figure img, [data-product-info-band] button[data-product-characteristics-gallery-trigger]')].length,cols:getComputedStyle(document.querySelector('[data-product-info-band]')).gridTemplateColumns.split(' ').length,tiles:cards.map(rect),alts:cards.map(el=>el.querySelector('img')?.alt)}
      })()`)
      if (slug==='balance' && width>900) {
        assert(d.effect.present,'CMS switch true must render a blur veil')
        assert.equal(d.effect.photoFilter,'none','uncovered section of the image must stay sharp')
        for(let i=0;i<100;i++){if(await cdp.evaluate("document.querySelector('[data-product-cover-blur]')?.dataset.coverFluidReady==='true'"))break;await delay(60)}
        assert(await cdp.evaluate("document.querySelector('[data-product-cover-blur]')?.dataset.coverFluidReady==='true'"),'WebGL field ready on desktop')
        assert.equal(d.effect.background,'rgba(0, 0, 0, 0)','no colour overlay')
        const changed=await cdp.evaluate(`(async()=>{const p=document.querySelector('[data-product-cover-blur]'),a=p.dataset.fluidFrame;await new Promise(r=>setTimeout(r,350));return a!==p.dataset.fluidFrame})()`);assert(changed,'WebGL field must animate')
        assert.equal(d.effect.pointer,'none','overlay must not block controls')
        assert(!d.effect.titleFilter.includes('blur('),'title must be sharp')
        assert.equal(d.effect.otherEffects,1,'effect only in hero')
      } else {
        assert.equal(d.effect.present,false,'false or missing switch must not blur')
        assert(!d.effect.photoFilter.includes('blur('),'unselected image must remain sharp')
      }
      assert.equal(d.name,expectedTitle,`${slug}@${width}: model name on SVG cover`)
      const [x,y,r,b]=d.t,[l,top,right,bottom]=d.hero
      assert(x>=l-1 && y>=top && r<=right+1 && b<=bottom+1 && r>x+10,`${slug}@${width} title cropped`)
      if(slug==='aspect'){assert.equal(d.visuals,0,'zero source photos must render zero images and viewer buttons');assert.equal(d.cols,1,'empty images must not reserve a column');assert.notEqual(d.ink,'rgb(255, 255, 255)','white text on neutral placeholder');assert(!d.g,'empty location renders an orphaned line');continue}
      const [gx,gy,gr,gb]=d.g
      assert(gx>=l && gy>=top && gr<=right+1 && gb<=bottom+1 && (r+5<=gx || b+5<=gy),`${slug}@${width} title/metadata collide`)
      assert(d.pin.includes(slug==='balance'?loc.place:'Другое место'),slug+' @'+width+' unexpected caption: '+d.pin)
      if(slug!=='balance')continue
      assert.equal(d.reason,'Предложенная локация и свет')
      assert.equal(d.shade,'rgba(0, 0, 0, 0.25)','approved overlay shade for legible white labels')
      assert(Math.abs((right-l)/(bottom-top)-(width>900?2.5:1))<.015,'cover art direction: wide / square')
      for (const val of [loc.coordinates,loc.dateTime,loc.sunPosition])assert(d.pin.replace(/\s+/g,' ').includes(val.replace(/\s+/g,' ')),val)
      assert.deepEqual(d.alts,['a','b','c'])
      const [a,e,f]=d.tiles
      assert(a[2]-a[0]>e[2]-e[0]+5 && Math.abs(e[1]-f[1])<2 && e[0]<f[0] && a[3]<=e[1],`3-tile 1+2 layout @${width}`)
      await cdp.evaluate("document.querySelectorAll('[data-product-characteristics-gallery-trigger]')[1].click()")
      assert(await cdp.evaluate("!!document.querySelector('[data-product-fullscreen-gallery][role=dialog]')"),'viewer does not open')
    }
  }
  await cdp.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  await cdp.send('Page.navigate',{url:`${origin}/catalog?product=balance`})
  for(let i=0;i<200;i++){if(await cdp.evaluate("!!document.querySelector('[data-product-cover-blur]')").catch(()=>false))break;await delay(60)}
  for(let i=0;i<100;i++){if(await cdp.evaluate("document.querySelector('[data-product-cover-blur]')?.dataset.coverFluidReady==='true'"))break;await delay(60)}
  assert(await cdp.evaluate(`(async()=>{const p=document.querySelector('[data-product-cover-blur]'),a=p.dataset.fluidFrame;await new Promise(r=>setTimeout(r,300));return a===p.dataset.fluidFrame})()`),'reduced motion keeps static rendered field')
  console.log('Product cover passport OK: 3 distinct products × 5 widths, 4 lines, fallback, no overlaps, 3-photo grid/reader.')
} finally { if(session)cleanupChromeSession(session);await server.close();await fs.rm(temporaryCache,{recursive:true,force:true}) }
