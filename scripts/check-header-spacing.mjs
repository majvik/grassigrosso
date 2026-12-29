import assert from 'node:assert/strict'
import { startCatalogChromeSession, cleanupChromeSession, delay } from './lib/catalog-chrome-session.mjs'

const origin = process.env.CATALOG_UI_BASE_URL || 'http://127.0.0.1:18622'
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), 'Use isolated loopback preview')
const paths = ['/', '/hotels', '/dealers', '/catalog', '/documents', '/contacts', '/privacy', '/terms', '/cookies', '/personal-data-consent', '/404', '/unsubscribe', '/download-catalog', '/product-page-prototype', '/collection-page-prototype', '/catalog?product=discovery', '/catalog?collection=relax']
const widths = [320, 390, 768, 769, 900, 901, 1024, 1200, 1201, 1439, 1440, 1920, 2560]
const session = await startCatalogChromeSession('about:blank', '')
let count = 0
try {
 const { cdp } = session
 for (const route of paths) {
  await cdp.send('Page.navigate', {url: origin + route})
  const product = route.includes('product=') || route === '/product-page-prototype'
  const collection = route.includes('collection=') || route === '/collection-page-prototype'
  for (let i=0; i<180; i++) {
   const ready = await cdp.evaluate(`location.href===${JSON.stringify(origin+route)} && document.readyState!=='loading' && !!document.querySelector('.header-main-content') && (!${product} || document.documentElement.classList.contains('product-page-prototype-view')) && (!${collection} || document.documentElement.classList.contains('collection-page-prototype-view')) && (!${route==='/download-catalog'} || !!document.querySelector('#download-catalog-title')) && (!${route==='/unsubscribe'} || !!document.querySelector('#unsubscribe-title'))`).catch(()=>false)
   if (ready) break
   if (i===179) throw new Error('Route not ready: '+route)
   await delay(50)
  }
  for (const width of widths) {
   await cdp.send('Emulation.setDeviceMetricsOverride', {width,height:900,deviceScaleFactor:1,mobile:false})
   await delay(50) // allow the site's wide-screen zoom resize handler to settle
   const metrics = await cdp.evaluate(`(async()=>{
    await document.fonts.ready;
    const h=document.querySelector('.header-main'),c=h.querySelector('.header-main-content'),logo=c.querySelector('.logo-img'),menu=c.querySelector('.mobile-menu-btn'),nav=c.querySelector('.header-nav-wrapper'),main=document.querySelector('main'),root=document.documentElement;
    const hs=getComputedStyle(h),cs=getComputedStyle(c),zoom=parseFloat(getComputedStyle(root).zoom)||1;
    const visible=e=>getComputedStyle(e).display!=='none'&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0;
    const row=[...c.children].filter(visible).map(e=>e.getBoundingClientRect()),rowTop=Math.min(...row.map(r=>r.top)),rowBottom=Math.max(...row.map(r=>r.bottom));
    const cr=c.getBoundingClientRect(),hr=h.getBoundingClientRect(),hasLine=parseFloat(cs.borderBottomWidth)>0;
    const first=[...main.querySelectorAll('h1,h2,img,video,a,canvas')].filter(visible).sort((a,b)=>a.getBoundingClientRect().top-b.getBoundingClientRect().top)[0];
    const firstGap=first?first.getBoundingClientRect().top-cr.bottom:null;
    root.style.setProperty('--header-lead-cut','0px');const oldGap=first?first.getBoundingClientRect().top-c.getBoundingClientRect().bottom:null;root.style.removeProperty('--header-lead-cut');
    return {viewport:innerWidth,zoom,top:rowTop-hr.top,bottom:cr.bottom-rowBottom-parseFloat(cs.borderBottomWidth)*zoom,outerBottom:hr.bottom-cr.bottom,leadDelta:oldGap===null?null:oldGap-firstGap,left:parseFloat(hs.paddingLeft),right:parseFloat(hs.paddingRight),logoHeight:logo.getBoundingClientRect().height,nav:getComputedStyle(nav).display,menu:getComputedStyle(menu).display,hasLine}
   })()`)
   const oldTop=width<=900?24:width<=1200?32:width<=1439?40:48
   const label=route+'@'+width
   assert.equal(metrics.viewport,width,label+' viewport')
   const zoom=Math.max(1,width/1920)
   assert(Math.abs(metrics.zoom-zoom)<.001,label+' existing site zoom')
   const expected=oldTop*zoom-8
   assert(Math.abs(metrics.top-expected)<.5,label+' consistent visible upper band: '+JSON.stringify(metrics))
   assert(Math.abs(metrics.bottom-expected)<.5,label+' consistent visible lower band: '+JSON.stringify(metrics))
   if(metrics.hasLine)assert(metrics.leadDelta!==null&&Math.abs(metrics.leadDelta-8)<.5,label+' actual post-divider visual gap must shrink 8px: '+JSON.stringify(metrics))
   else assert(Math.abs(metrics.outerBottom)<.5,label+' no doubled outer gap before full-bleed cover: '+JSON.stringify(metrics))
   const gutter=width<=768?16:width<=900?24:width<=1200?32:width<=1439?40:64
   assert.equal(metrics.left,gutter,label+' left gutter unchanged');assert.equal(metrics.right,gutter,label+' right gutter unchanged')
   assert(Math.abs(metrics.logoHeight-(width<=768?32:48)*zoom)<.2,label+' logo size unchanged')
   assert.equal(metrics.nav==='none',width<=900,label+' menu breakpoint unchanged')
   assert.equal(metrics.menu==='none',width>900,label+' mobile menu visibility unchanged')
   assert.equal(metrics.hasLine,!product&&!collection,label+' existing divider unchanged')
   if(width===390||width===900){
    for(let i=0;i<100;i++){
     if(await cdp.evaluate("document.querySelector('.mobile-menu-overlay').classList.contains('active')"))break
     await cdp.evaluate("document.querySelector('.mobile-menu-btn').click()");await delay(60)
    }
    await delay(350)
    const overlay=await cdp.evaluate(`(()=>{const o=document.querySelector('.mobile-menu-overlay'),h=o.querySelector('.mobile-menu-header'),s=getComputedStyle(h);return {open:o.classList.contains('active'),top:parseFloat(s.paddingTop),bottom:parseFloat(s.paddingBottom),closeHeight:h.querySelector('.mobile-menu-close').getBoundingClientRect().height}})()`)
    assert(overlay.open&&Math.abs(overlay.top-16)<.1&&Math.abs(overlay.bottom-16)<.1,label+' open mobile menu header spacing: '+JSON.stringify(overlay))
    await cdp.evaluate("document.querySelector('.mobile-menu-close').click()")
    await delay(350)
   }
   count++
  }
  console.log(route, widths.length, 'widths PASS')
 }
 console.log('Header spacing PASS:',count)
} finally { cleanupChromeSession(session) }
