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
      if(!this.canvas.hasAttribute('data-product-cover-blur')) return
      const program=this.getParameter(this.CURRENT_PROGRAM)
      window.__fluidPointer=Array.from(this.getUniform(program,this.getUniformLocation(program,'u_pointer')))
      if(window.__fluidAlpha) return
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
  // A browser may throttle rAF or fail to deliver pointer events during
  // compositing. A mousemove must update the rendered field synchronously,
  // not merely store coordinates for an animation frame that may never fire.
  const cursor=await cdp.evaluate(`(()=>{
    const hero=document.querySelector('[data-product-cover-image]'),r=hero.getBoundingClientRect()
    hero.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:r.left+.19*r.width,clientY:r.top+.30*r.height}))
    return window.__fluidPointer
  })()`)
  assert(Math.abs(cursor[0]-.19)<.01 && Math.abs(cursor[1]-.70)<.01,'mouse fallback must draw at the cursor immediately: '+JSON.stringify(cursor))
  const second=await cdp.evaluate(`(()=>{
    const hero=document.querySelector('[data-product-cover-image]'),r=hero.getBoundingClientRect()
    hero.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerType:'mouse',clientX:r.left+.78*r.width,clientY:r.top+.65*r.height}))
    return window.__fluidPointer
  })()`)
  assert(Math.abs(second[0]-.78)<.01 && Math.abs(second[1]-.35)<.01,'pointer event must immediately recapture field: '+JSON.stringify(second))
  await delay(250)
  const held=await cdp.evaluate('window.__fluidPointer')
  assert(Math.hypot(held[0]-.78,held[1]-.35)<.015,'brief cursor hold')
  await delay(1800)
  const released=await cdp.evaluate('window.__fluidPointer')
  assert(Math.hypot(released[0]-.78,released[1]-.35)>.025,'idle drift must resume')
  // Reduced motion still renders only a static field.
  await cdp.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  await delay(100)
  const reduced=await cdp.evaluate('window.__fluidPointer')
  const reducedAfter=await cdp.evaluate(`(()=>{
    const hero=document.querySelector('[data-product-cover-image]'),r=hero.getBoundingClientRect()
    hero.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:r.left+.1*r.width,clientY:r.top+.1*r.height}))
    return window.__fluidPointer
  })()`)
  assert.deepEqual(reducedAfter,reduced,'reduced motion stays static')
  // Existing blur stays desktop-only.
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false})
  for(let i=0;i<100 && await cdp.evaluate("!!document.querySelector('[data-product-cover-blur]')");i++)await delay(60)
  assert.equal(await cdp.evaluate("!!document.querySelector('[data-product-cover-blur]')"),false)
  console.log('Orto Foam Plus: real GPU pixels premultiplied, transparent edges, visible glass, mouse/pointer recapture, hold, autonomous drift, reduced motion and mobile')
} finally {cleanupChromeSession(session)}
