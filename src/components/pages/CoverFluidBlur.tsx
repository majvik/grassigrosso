import { useEffect, useRef, useState } from 'react'
import styles from './ProductPagePrototype.module.css'

const DESKTOP = '(min-width: 901px)'
const VERTEX = `
attribute vec2 a_position;
varying vec2 v_uv;
void main(){v_uv=a_position*.5+.5;gl_Position=vec4(a_position,0.,1.);}
`
// Original colour-neutral fluid field. Domain-warped value noise and a broad,
// moving wave blend a softly focused sample of the actual hero over itself.
// This is an alpha effect only: no synthetic colours and no replacement photo.
const FRAGMENT = `
precision highp float;
varying vec2 v_uv;
uniform sampler2D u_photo;
uniform vec2 u_uvScale;
uniform vec2 u_uvOffset;
uniform vec2 u_pixel;
uniform vec2 u_pointer;
uniform float u_aspect;
uniform float u_time;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 s=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1.,0.)),s.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),s.x),s.y);}
float fbm(vec2 p){return .57*noise(p)+.29*noise(p*2.07+3.1)+.14*noise(p*4.13-2.7);}
void main(){
  vec2 p=vec2(v_uv.x*u_aspect,v_uv.y), m=vec2(u_pointer.x*u_aspect,u_pointer.y);
  float t=u_time*.16;
  // The entire fluid field lives in cursor-relative coordinates. Its soft
  // boundary can deform, but its centre follows the cursor every frame.
  vec2 local=p-m;
  vec2 q=local*1.35+vec2(t*.31,-t*.19);
  vec2 flow=vec2(fbm(q+vec2(0.,t*.38)),fbm(q+vec2(4.7,-t*.26)))-.5;
  vec2 warp=local+flow*.52;
  float n=fbm(warp*1.65+vec2(t*.43,-t*.27));
  float swell=.5+.5*sin(warp.x*3.05+warp.y*3.6+flow.x*5.2+t);
  float fluid=smoothstep(.20,.78,mix(n,swell,.43));
  float distanceToCursor=length(local/vec2(1.05,.68)+flow*.18);
  float envelope=1.-smoothstep(.20,1.,distanceToCursor);
  float field=envelope*mix(.56,1.,fluid);
  // Broad, soft, colourless glass while the distant photo remains sharp.
  float radius=1.5+5.8*field;
  vec2 uv=v_uv*u_uvScale+u_uvOffset+flow*u_pixel*field*2.2;
  vec2 s=u_pixel*radius;
  vec4 c=texture2D(u_photo,uv)*.20;
  c+=texture2D(u_photo,uv+vec2(s.x,0.))*.12;
  c+=texture2D(u_photo,uv-vec2(s.x,0.))*.12;
  c+=texture2D(u_photo,uv+vec2(0.,s.y))*.12;
  c+=texture2D(u_photo,uv-vec2(0.,s.y))*.12;
  c+=texture2D(u_photo,uv+vec2(s.x,s.y)*.71)*.08;
  c+=texture2D(u_photo,uv+vec2(-s.x,s.y)*.71)*.08;
  c+=texture2D(u_photo,uv+vec2(s.x,-s.y)*.71)*.08;
  c+=texture2D(u_photo,uv-vec2(s.x,s.y)*.71)*.08;
  // Use a premultiplied framebuffer: WebKit has composited straight-alpha
  // WebGL canvases as premultiplied, producing bright/clipped glass edges.
  float alpha=field*.82;
  gl_FragColor=vec4(c.rgb*alpha,alpha);
}`

function compile(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source); gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) { gl.deleteShader(shader); return null }
  return shader
}

export function CoverFluidBlur() {
  const [desktop, setDesktop] = useState(() => typeof window !== 'undefined' && window.matchMedia(DESKTOP).matches)
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const media = window.matchMedia(DESKTOP)
    const update = () => setDesktop(media.matches)
    media.addEventListener('change', update); update()
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    const view = canvas.current, host = view?.parentElement
    const photo = host?.querySelector<HTMLImageElement>('[data-product-cover-media]')
    if (!desktop || !view || !host || !photo) return
    const gl = view.getContext('webgl', { alpha:true, antialias:false, premultipliedAlpha:true, powerPreference:'low-power' })
    if (!gl) return
    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX), fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT)
    const program = gl.createProgram(), buffer = gl.createBuffer(), texture = gl.createTexture()
    if (!vs || !fs || !program || !buffer || !texture) return
    gl.attachShader(program,vs);gl.attachShader(program,fs);gl.linkProgram(program)
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) return
    gl.useProgram(program);gl.bindBuffer(gl.ARRAY_BUFFER,buffer)
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW)
    const pos = gl.getAttribLocation(program,'a_position');gl.enableVertexAttribArray(pos);gl.vertexAttribPointer(pos,2,gl.FLOAT,false,0,0)
    const u = Object.fromEntries(['u_photo','u_uvScale','u_uvOffset','u_pixel','u_pointer','u_aspect','u_time'].map(name=>[name,gl.getUniformLocation(program,name)]))
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture);gl.uniform1i(u.u_photo,0)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);gl.clearColor(0,0,0,0)
    const reduce=window.matchMedia('(prefers-reduced-motion: reduce)')
    const current={x:.5,y:.5}
    const pointerHoldMs=1200
    let holdUntil=0
    let source='',imageW=0,imageH=0,raf=0,visible=true,last=0,time=0,frame=0,lost=false
    const upload=()=>{
      if(!photo.complete||!photo.naturalWidth||!photo.currentSrc||lost)return false
      if(source===photo.currentSrc)return true
      try{gl.bindTexture(gl.TEXTURE_2D,texture);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,photo)}catch{return false}
      if(gl.getError()!==gl.NO_ERROR)return false
      source=photo.currentSrc;imageW=photo.naturalWidth;imageH=photo.naturalHeight;return true
    }
    const paint=()=>{
      if(!upload())return
      const w=host.clientWidth,h=host.clientHeight;if(!w||!h)return
      // CSS-pixel rendering is enough for the softly blurred overlay; the base
      // responsive photograph keeps its full retina resolution underneath.
      if(view.width!==w||view.height!==h){view.width=w;view.height=h}
      gl.viewport(0,0,w,h);gl.clear(gl.COLOR_BUFFER_BIT)
      const a=w/h,ia=imageW/imageH, sx=Math.min(1,a/ia),sy=Math.min(1,ia/a)
      // Match the actual cover art direction even for CMS models without a passport.
      const position=getComputedStyle(photo).objectPosition.split(' ')
      const fraction=(value:string|undefined,fallback:number)=>value==='top'||value==='left'?0:value==='bottom'||value==='right'?1:value?.endsWith('%')?Math.max(0,Math.min(1,parseFloat(value)/100)):fallback
      gl.uniform2f(u.u_uvScale,sx,sy);gl.uniform2f(u.u_uvOffset,(1-sx)*fraction(position[0],.5),(1-sy)*(1-fraction(position[1],.5)))
      gl.uniform2f(u.u_pixel,sx/w,sy/h);gl.uniform1f(u.u_aspect,a)
      gl.uniform2f(u.u_pointer,current.x,current.y);gl.uniform1f(u.u_time,time)
      gl.drawArrays(gl.TRIANGLE_STRIP,0,4);gl.flush()
      view.dataset.coverFluidReady='true';view.dataset.fluidFrame=String(++frame)
    }
    const tick=(now:number)=>{
      raf=0;if(!visible||document.hidden||lost||reduce.matches){last=0;return}
      if(!last||now-last>=1000/30){const dt=last?Math.min((now-last)/1000,.1):0;last=now;time+=dt
        if(now>=holdUntil){
          // Slow autonomous travel even when a stationary mouse is over
          // the hero; release continuously from the last captured position.
          const step=1-Math.exp(-dt*.85)
          current.x+=(.5+.24*Math.cos(time*.17)-current.x)*step
          current.y+=(.5+.18*Math.sin(time*.23)-current.y)*step
        }
        paint()}
      raf=requestAnimationFrame(tick)
    }
    let lastPointerX=NaN,lastPointerY=NaN
    const sync=()=>{if(reduce.matches){lastPointerX=NaN;lastPointerY=NaN;if(raf)cancelAnimationFrame(raf);raf=0;last=0;time=0;current.x=current.y=.5;holdUntil=0;paint()}
      else if(visible&&!document.hidden&&!lost&&!raf)raf=requestAnimationFrame(tick)}
    // Safari can throttle/stop the animation callback while the hero still
    // receives mouse events. Submit pointer-driven frames directly, and use
    // capture plus legacy mousemove so the actual hit target cannot swallow
    // cursor movement. The autonomous loop still owns the idle drift.
    const pointer=(e:MouseEvent|PointerEvent)=>{
      if(reduce.matches||('pointerType' in e && e.pointerType==='touch')||lost)return
      const b=host.getBoundingClientRect()
      if(!b.width||!b.height||e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)return
      if(e.clientX===lastPointerX&&e.clientY===lastPointerY)return
      lastPointerX=e.clientX;lastPointerY=e.clientY
      holdUntil=performance.now()+pointerHoldMs
      current.x=(e.clientX-b.left)/b.width
      current.y=1-(e.clientY-b.top)/b.height
      visible=true
      paint();sync()
    }
    const leave=()=>{holdUntil=0;lastPointerX=NaN;lastPointerY=NaN}
    const onLoad=()=>{source='';paint();sync()}
    const onLost=(e:Event)=>{e.preventDefault();lost=true;if(raf)cancelAnimationFrame(raf);raf=0;delete view.dataset.coverFluidReady}
    const observer=new IntersectionObserver(([e])=>{visible=e.isIntersecting;sync()},{rootMargin:'100px'});observer.observe(host)
    const resize=new ResizeObserver(()=>{paint();sync()});resize.observe(host)
    photo.addEventListener('load',onLoad);host.addEventListener('pointermove',pointer,{passive:true,capture:true});host.addEventListener('mousemove',pointer,{passive:true,capture:true});host.addEventListener('pointerenter',pointer,{passive:true});host.addEventListener('pointerleave',leave)
    view.addEventListener('webglcontextlost',onLost);reduce.addEventListener('change',sync);document.addEventListener('visibilitychange',sync);paint();sync()
    return ()=>{if(raf)cancelAnimationFrame(raf);observer.disconnect();resize.disconnect();photo.removeEventListener('load',onLoad);host.removeEventListener('pointermove',pointer,true);host.removeEventListener('mousemove',pointer,true);host.removeEventListener('pointerenter',pointer);host.removeEventListener('pointerleave',leave);view.removeEventListener('webglcontextlost',onLost);reduce.removeEventListener('change',sync);document.removeEventListener('visibilitychange',sync);gl.deleteTexture(texture);gl.deleteBuffer(buffer);gl.deleteProgram(program);gl.deleteShader(vs);gl.deleteShader(fs)}
  }, [desktop])
  if(!desktop)return null
  return <canvas ref={canvas} className={styles.coverBlurVeil} data-product-cover-blur aria-hidden="true" />
}
