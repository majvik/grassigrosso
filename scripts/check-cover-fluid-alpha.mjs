import assert from 'node:assert/strict'
import { startCatalogChromeSession, cleanupChromeSession, delay } from './lib/catalog-chrome-session.mjs'

process.env.CATALOG_CHROME_WEBGL = '1'
const origin=process.env.CATALOG_UI_BASE_URL || 'http://127.0.0.1:18622'
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),'Use isolated loopback preview')
const session=await startCatalogChromeSession('about:blank','')
try {
  const {cdp}=session
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false})
  await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const draw=WebGLRenderingContext.prototype.drawArrays
    WebGLRenderingContext.prototype.drawArrays=function(...args){
      draw.apply(this,args)
      if(!this.canvas.hasAttribute('data-product-cover-blur') || window.__fluidAlpha) return
      const w=this.drawingBufferWidth,h=this.drawingBufferHeight
      if(w<100||h<100)return
      const samples=[]
      for(let y=1;y<10;y++)for(let x=1;x<10;x++){
        const p=new Uint8Array(4)
        this.readPixels(Math.floor(w*x/10),Math.floor(h*y/10),1,1,this.RGBA,this.UNSIGNED_BYTE,p)
        samples.push(Array.from(p))
      }
      window.__fluidAlpha={premultiplied:this.getContextAttributes().premultipliedAlpha,samples}
    }
  })()`})
  await cdp.send('Page.navigate',{url:origin+'/catalog?product=ortofoam-plus'})
  let frame
  for(let i=0;i<200&&!frame;i++){await delay(60);frame=await cdp.evaluate('window.__fluidAlpha||null').catch(()=>null)}
  assert(frame,'Orto Foam Plus fluid shader did not draw')
  assert(frame.premultiplied,'WebKit compositing requires premultiplied alpha')
  assert(frame.samples.some(p=>p[3]>60),'visible glass required')
  assert(frame.samples.some(p=>p[3]===0),'transparent area required')
  for(const [r,g,b,a] of frame.samples)assert(Math.max(r,g,b)<=a+1,'RGB must not exceed alpha: '+[r,g,b,a])
  // Existing blur stays desktop-only.
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false})
  for(let i=0;i<100 && await cdp.evaluate("!!document.querySelector('[data-product-cover-blur]')");i++)await delay(60)
  assert.equal(await cdp.evaluate("!!document.querySelector('[data-product-cover-blur]')"),false)
  console.log('Orto Foam Plus: real GPU pixels premultiplied, transparent edges, visible glass, mobile disabled')
} finally {cleanupChromeSession(session)}
