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
  // Read actual alpha from the shader's next rendered frame, not a CSS proxy.
  await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const draw=WebGLRenderingContext.prototype.drawArrays;
    WebGLRenderingContext.prototype.drawArrays=function(...args){
      const result=draw.apply(this,args),probe=window.__glassProbe;
      if(probe && this.canvas.matches('[data-product-cover-blur]')){
        const gl=this,w=gl.drawingBufferWidth,h=gl.drawingBufferHeight;
        const alpha=(x,y)=>{const a=new Uint8Array(4);gl.readPixels(Math.round(x*(w-1)),Math.round((1-y)*(h-1)),1,1,gl.RGBA,gl.UNSIGNED_BYTE,a);return a[3]/255};
        const program=gl.getParameter(gl.CURRENT_PROGRAM);
        const pointer=Array.from(gl.getUniform(program,gl.getUniformLocation(program,'u_pointer')));
        window.__glassResult={pointer,near:alpha(probe.x,probe.y),far:alpha(1-probe.x,1-probe.y)};
        delete window.__glassProbe;
      }
      return result;
    };
  })()`})

  for (const width of [320,390,768,1280,1900]) {
    await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false})
    for (const [slug,expectedTitle] of [['balance','Balance'],['balance-comfort','Balance Comfort'],['aspect',bySlug.aspect.name]]) {
      await cdp.send('Page.navigate',{url:`${origin}/catalog?product=${slug}`})
      let ready=false
      for(let i=0;i<350 && !ready;i++){await delay(60);ready=await cdp.evaluate(`location.search===${JSON.stringify('?product='+slug)} && !!document.querySelector('[data-product-cover-image]')`).catch(()=>false)}
      assert(ready,slug+' React route did not mount')
      await cdp.evaluate("window.scrollTo({top:0,behavior:'instant'})")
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
        const changed=await cdp.evaluate(`(async()=>{const p=document.querySelector('[data-product-cover-blur]'),a=p.dataset.fluidFrame;for(let i=0;i<60&&a===p.dataset.fluidFrame;i++)await new Promise(r=>setTimeout(r,50));return a!==p.dataset.fluidFrame})()`);assert(changed,'WebGL field must animate')
        assert.equal(d.effect.pointer,'none','overlay must not block controls')
        assert(!d.effect.titleFilter.includes('blur('),'title must be sharp')
        assert.equal(d.effect.otherEffects,1,'effect only in hero')
        // Move the real pointer to opposite quadrants. The blur must be
        // centered there and not remain spread over the opposite quadrant.
        await cdp.evaluate("document.querySelector('[data-product-cover-image]').scrollIntoView({block:'start',behavior:'instant'})")
        for(const [x,y] of [[.22,.25],[.78,.65],[.50,.50]]){
          const [l,t,r,b]=await cdp.evaluate("(()=>{const b=document.querySelector('[data-product-cover-image]').getBoundingClientRect();return [b.left,b.top,b.right,b.bottom]})()")
          const hit=`!!document.elementFromPoint(${l+(r-l)*x},${t+(b-t)*y})?.closest('[data-product-cover-image]')`
          for(let i=0;i<100 && !await cdp.evaluate(hit);i++)await delay(60)
          assert(await cdp.evaluate(hit),'hero pointer target blocked')
          await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:l+(r-l)*x,y:t+(b-t)*y})
          await delay(140)
          const measured=await cdp.evaluate(`(async()=>{window.__glassResult=null;window.__glassProbe={x:${x},y:${y}};for(let i=0;i<100&&!window.__glassResult;i++)await new Promise(r=>setTimeout(r,40));return window.__glassResult})()`)
          assert(measured,'shader frame was not sampled: '+JSON.stringify(await cdp.evaluate(`({hidden:document.hidden,frame:document.querySelector('[data-product-cover-blur]')?.dataset.fluidFrame,hook:WebGLRenderingContext.prototype.drawArrays.toString().includes('__glassProbe'),pending:!!window.__glassProbe,scroll:window.scrollY,hero:document.querySelector('[data-product-cover-image]')?.getBoundingClientRect().toJSON()})`)))
          assert(Math.abs(measured.pointer[0]-x)<.015 && Math.abs(measured.pointer[1]-(1-y))<.015,`cursor not followed at ${x},${y}: ${JSON.stringify(measured)}`)
          assert(measured.near>.30,`glass must be visible at cursor ${JSON.stringify(measured)}`)
          if(x!==.5)assert(measured.far<.12,`opposite quadrant must remain sharp ${JSON.stringify(measured)}`)
          console.log('glass pointer',width,x,y,JSON.stringify(measured))
        }
        const sample=()=>cdp.evaluate(`(async()=>{window.__glassResult=null;window.__glassProbe={x:.5,y:.5};for(let i=0;i<100&&!window.__glassResult;i++)await new Promise(r=>setTimeout(r,40));return window.__glassResult?.pointer})()`)
        // A stationary pointer stays sticky briefly, then releases without
        // ever leaving the hero. A new move must recapture the field.
        await delay(250)
        const held=await sample()
        assert(held && Math.hypot(held[0]-.5,held[1]-.5)<.015,'glass must hold at pointer briefly')
        await delay(1600)
        const released=await sample()
        assert(released && Math.hypot(released[0]-.5,released[1]-.5)>.025,'stationary cursor must release the drifting glass')
        const [l,t,r,b]=await cdp.evaluate("(()=>{const b=document.querySelector('[data-product-cover-image]').getBoundingClientRect();return [b.left,b.top,b.right,b.bottom]})()")
        await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:l+(r-l)*.52,y:t+(b-t)*.48})
        await delay(140)
        const recaptured=await sample()
        assert(recaptured && Math.hypot(recaptured[0]-.52,recaptured[1]-.52)<.02,'pointer motion must recapture glass')
        // Leave the hero: the centre should drift continuously, not freeze or jump.
        assert(b<896,'test needs an outside pointer position')
        await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:width/2,y:Math.ceil(b)+2})
        const initial=await sample()
        await delay(1100)
        const drifted=await sample()
        assert(initial && drifted,'idle field frames did not render')
        const travel=Math.hypot(initial[0]-drifted[0],initial[1]-drifted[1])
        assert(travel>.018 && travel<.25,`idle glass must drift smoothly, distance=${travel}`)
        console.log('glass idle drift',width,travel)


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
