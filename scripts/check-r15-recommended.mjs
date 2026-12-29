import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import { startCatalogChromeSession, cleanupChromeSession, delay } from './lib/catalog-chrome-session.mjs'
const base=process.env.CATALOG_UI_BASE_URL||'http://127.0.0.1:18622',api=process.env.CATALOG_API_BASE_URL||'http://127.0.0.1:18620'
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(base)&&/^http:\/\/127\.0\.0\.1:\d+$/.test(api),'Loopback only')
const expected=['balance','bliss','orient'],text=await fs.readFile('public/catalog-products.snapshot.json','utf8'),manifest=JSON.parse(await fs.readFile('public/catalog-snapshot.manifest.json','utf8'))
const full=JSON.parse(text).items,listing=JSON.parse(await fs.readFile('public/catalog-products-listing.snapshot.json','utf8')).items
assert.equal(crypto.createHash('sha256').update(text).digest('hex'),manifest.productsSha256)
for(const items of [full,listing]){assert.deepEqual(items.slice(0,3).map(p=>p.slug),expected);assert(items.slice(0,3).every(p=>p.isRecommended===true))}
const flags=new Map(full.map(p=>[p.slug,p.isRecommended===true]))
for(const path of ['/api/catalog/products','/api/catalog/products?view=listing']){const r=await fetch(api+path);assert.equal(r.status,200);const payload=await r.json();assert.deepEqual(payload.items.map(p=>[p.slug,p.isRecommended===true]),[...flags])}
const session=await startCatalogChromeSession(base,'/catalog')
try{for(const width of [390,1900]){await session.cdp.send('Emulation.setDeviceMetricsOverride',{width,height:960,deviceScaleFactor:1,mobile:false});let cards=[];for(let i=0;i<120;i++){cards=await session.cdp.evaluate(`Array.from(document.querySelectorAll('article.catalogue-new-card[data-product-slug]')).map(c=>[c.dataset.productSlug,c.dataset.recommended==='true'])`);if(expected.every(s=>cards.some(c=>c[0]===s&&c[1])))break;await delay(60)}assert(expected.every(s=>cards.some(c=>c[0]===s&&c[1])),'expected recommended cards are visible at '+width);for(const [slug,flag] of cards)assert.equal(flag,flags.get(slug),slug+' recommendation flag');console.log(width,'recommended DOM PASS')}}finally{cleanupChromeSession(session)}
console.log('R15 first three recommendation flags PASS')
