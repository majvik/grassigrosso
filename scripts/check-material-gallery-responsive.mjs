import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { startCatalogChromeSession, cleanupChromeSession, delay } from './lib/catalog-chrome-session.mjs'

const origin=process.env.CATALOG_UI_BASE_URL || 'http://127.0.0.1:18622'
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),'Use isolated loopback preview')
const feed=JSON.parse(await fs.readFile('public/catalog-products.snapshot.json','utf8')).items
const products=new Map(feed.map(p=>[p.slug,p.pageMaterials.length]))
const cases=[['discovery',1280],['balance-comfort',1280],['orient',1280],['orient-plus',1281],['discovery',1281],['imperio',1440],['galaksi',1920],['discovery',390],['discovery',2048],['discovery',2560],['orient',2560],['discovery',1600],['orient',1600]]
if(process.argv.includes('--all')) for(const p of feed)for(const w of [1280,1920])if(!cases.some(([s,n])=>s===p.slug&&n===w))cases.push([p.slug,w])
const session=await startCatalogChromeSession('about:blank','')
try {
 const {cdp}=session
 for(const [slug,width] of cases){
  const count=products.get(slug),carousel=width<=900||(width<=1280&&count>3)
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:960,deviceScaleFactor:1,mobile:false})
  await cdp.send('Page.navigate',{url:origin+'/catalog?product='+slug})
  for(let i=0;i<200;i++){if(await cdp.evaluate(`location.search===${JSON.stringify('?product='+slug)} && document.querySelectorAll('[data-product-editorial-gallery] figure').length===${count}`).catch(()=>false))break;await delay(60)}
  const metrics=await cdp.evaluate(`(async()=>{
    await document.fonts.ready;
    const g=document.querySelector('[data-product-editorial-gallery]'),cards=[...g.querySelectorAll('figure')],list=cards.map(c=>{
      const strong=c.querySelector('strong'),lead=c.querySelector('figcaption span'),caption=c.querySelector('figcaption')
      return {title:strong.textContent,w:c.getBoundingClientRect().width,fontsize:parseFloat(getComputedStyle(strong).fontSize),leadsize:parseFloat(getComputedStyle(lead).fontSize),detailsSize:parseFloat(getComputedStyle(c.querySelector('figcaption span:last-child')).fontSize),overflow:[strong,lead].some(e=>e.scrollWidth>e.clientWidth+1),captionHeight:caption.clientHeight,cardHeight:c.clientHeight}
    });return {count:cards.length,overflowX:getComputedStyle(g).overflowX,scrollWidth:g.scrollWidth,clientWidth:g.clientWidth,list,captionWidths:list.map(c=>c.w),documentWidth:document.documentElement.scrollWidth,right:g.getBoundingClientRect().right,left:g.getBoundingClientRect().left,viewport:document.documentElement.clientWidth}
  })()`)
  assert.equal(metrics.count,count,slug+' materials count')
  assert.equal(metrics.overflowX,carousel?'auto':'hidden',slug+'@'+width+' count-dependent gallery')
  if(carousel&&count>1)assert(metrics.scrollWidth>metrics.clientWidth+20,slug+'@'+width+' carousel scroll range')
  if(carousel){
   assert(Math.abs(metrics.right-metrics.viewport)<=2,slug+'@'+width+' carousel should reach the right viewport edge: '+JSON.stringify({right:metrics.right,viewport:metrics.viewport}))
   assert(metrics.documentWidth<=metrics.viewport+2,slug+'@'+width+' no page overflow')
   const settled=await cdp.evaluate(`(async()=>{const g=document.querySelector('[data-product-editorial-gallery]');g.scrollLeft=g.scrollWidth;await new Promise(r=>setTimeout(r,150));const cards=[...g.querySelectorAll('figure')],left=g.getBoundingClientRect().left,last=cards.at(-1).getBoundingClientRect();return {nearest:Math.min(...cards.map(c=>Math.abs(c.getBoundingClientRect().left-left))),lastLeft:last.left,lastRight:last.right,left,viewport:document.documentElement.clientWidth}})()`)
   assert(settled.nearest<=2,slug+'@'+width+' terminal left snap '+JSON.stringify(settled))
   if(width>900)assert(Math.abs(settled.viewport-settled.lastRight-settled.left)<=2,slug+' terminal right gutter')
   else assert(Math.abs(settled.lastLeft-settled.left)<=2,slug+' mobile final card aligned')
   await cdp.evaluate("document.querySelector('[data-product-editorial-gallery]').scrollLeft=0");await delay(60)
  }
  if(!carousel)assert(metrics.scrollWidth<=metrics.clientWidth+1,slug+'@'+width+' no horizontal overflow')
  for(const card of metrics.list){
   assert(card.fontsize<=18.05&&card.leadsize<=14.05&&card.detailsSize<=14.05,slug+'@'+width+' typography ceiling '+JSON.stringify(card))
   assert(card.fontsize>=15&&card.leadsize>=12.5,slug+'@'+width+' readable minimum')
   if(width>=1600)assert(Math.abs(card.fontsize-18)<.05&&Math.abs(card.leadsize-14)<.05,slug+'@'+width+' fixed wide typography')
   if(width>1280&&width<1600&&count>5)assert(card.fontsize<18&&card.leadsize<14,slug+' compact dense typography')
  }
  for(const card of metrics.list){assert(!card.overflow,slug+'@'+width+' clipped material title/lead: '+card.title);assert(card.captionHeight<=card.cardHeight+1,slug+'@'+width+' caption outside card: '+card.title)}
  if(width===1280&&slug==='discovery'){
   const end=await cdp.evaluate(`(async()=>{const g=document.querySelector('[data-product-editorial-gallery]');g.scrollLeft=g.scrollWidth;await new Promise(r=>setTimeout(r,150));const last=g.querySelector('figure:last-of-type').getBoundingClientRect();const left=g.getBoundingClientRect().left;return {right:last.right,viewport:document.documentElement.clientWidth,left,snapError:Math.min(...[...g.querySelectorAll('figure')].map(c=>Math.abs(c.getBoundingClientRect().left-left)))}})()`)
   assert(Math.abs(end.viewport-end.right-end.left)<=2,'last card must keep symmetric trailing gutter '+JSON.stringify(end))
   assert(end.snapError<=2,'terminal snap must show a whole first visible card '+JSON.stringify(end))
   await cdp.evaluate("document.querySelector('[data-product-editorial-gallery]').scrollLeft=0");await delay(200)

   for(let j=0;j<100;j++){if(await cdp.evaluate("!document.getElementById('preloader') || document.getElementById('preloader').classList.contains('hidden')"))break;await delay(60)}
   await cdp.evaluate(`document.querySelector('[data-cookie-necessary]')?.click();document.querySelector('[data-product-editorial-gallery]').scrollIntoView({block:'center',behavior:'instant'})`)
   for(let j=0;j<100;j++){if(await cdp.evaluate(`(()=>{const g=document.querySelector('[data-product-editorial-gallery]'),r=g.getBoundingClientRect();return !!document.elementFromPoint(r.left+r.width*.76,r.top+r.height*.30)?.closest('[data-product-editorial-gallery]')})()`))break;await delay(60)}
   await delay(250)
   const g=await cdp.evaluate(`(()=>{const g=document.querySelector('[data-product-editorial-gallery]'),r=g.getBoundingClientRect();g.scrollLeft=0;const hit=document.elementFromPoint(r.left+r.width*.76,r.top+r.height*.30);return{x:r.left+r.width*.76,y:r.top+r.height*.30,w:r.width,hit:hit?.outerHTML.slice(0,200),inGallery:!!hit?.closest('[data-product-editorial-gallery]')}})()`)
   assert(g.inGallery,'drag target blocked: '+JSON.stringify(g))
   const send=(type,x,buttons)=>cdp.send('Input.dispatchMouseEvent',{type,x,y:g.y,button:type==='mouseMoved'?'none':'left',buttons,clickCount:type==='mouseMoved'?0:1})
   await send('mousePressed',g.x,1)
   for(let i=1;i<=8;i++){await send('mouseMoved',g.x-i*g.w*.07,1);await delay(25)}
   const dragState=await cdp.evaluate("(()=>{const g=document.querySelector('[data-product-editorial-gallery]');return {left:g.scrollLeft,dragging:g.dataset.dragging}})()");const during=dragState.left
   await send('mouseReleased',g.x-g.w*.56,0)
   await delay(400)
   const after=await cdp.evaluate("document.querySelector('[data-product-editorial-gallery]').scrollLeft")
   assert(during>100&&after>100,'mouse drag must move real carousel, got '+JSON.stringify({during,after,dragState,g}))
   for(const [newWidth,layout] of [[1281,'desktop'],[1280,'carousel']]){
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:newWidth,height:960,deviceScaleFactor:1,mobile:false})
    for(let i=0;i<60;i++){if(await cdp.evaluate(`document.querySelector('[data-product-editorial-gallery]').dataset.layout===${JSON.stringify(layout)}`))break;await delay(60)}
    assert.equal(await cdp.evaluate("document.querySelector('[data-product-editorial-gallery]').dataset.layout"),layout,'live window resize')
   }
  }
  if(width===390&&slug==='discovery'){
   await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1})
   for(let j=0;j<100;j++){if(await cdp.evaluate("!document.getElementById('preloader') || document.getElementById('preloader').classList.contains('hidden')"))break;await delay(60)}
   await cdp.evaluate(`document.querySelector('[data-cookie-necessary]')?.click();document.querySelector('[data-product-editorial-gallery]').scrollIntoView({block:'center',behavior:'instant'})`)
   await delay(250)
   const g=await cdp.evaluate(`(()=>{const g=document.querySelector('[data-product-editorial-gallery]'),r=g.getBoundingClientRect();g.scrollLeft=0;return{x:r.left+r.width*.76,y:r.top+r.height*.30,w:r.width}})()`)
   const send=(type,x)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x,y:g.y,id:1}]})
   await send('touchStart',g.x)
   for(let i=1;i<=8;i++){await send('touchMove',g.x-i*g.w*.07);await delay(35)}
   await send('touchEnd',0);await delay(600)
   const after=await cdp.evaluate("document.querySelector('[data-product-editorial-gallery]').scrollLeft")
   assert(after>70,'native touch swipe must move carousel: '+after)
   await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:false})
  }
  console.log(slug,width,count,carousel?'carousel':'desktop',metrics.list.map(x=>Math.round(x.fontsize)).join('/'))
 }
 console.log('Material gallery responsive cases PASS:',cases.length)
}finally{cleanupChromeSession(session)}
