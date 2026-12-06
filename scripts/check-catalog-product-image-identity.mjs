import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

const api = process.env.CATALOG_API_BASE_URL
async function loadFeed(listing = false) {
  if (api) {
    const url = new URL('/api/catalog/products', api)
    if (listing) url.searchParams.set('view', 'listing')
    const response = await fetch(url)
    assert(response.ok, `Catalog API HTTP ${response.status}`)
    return response.json()
  }
  const suffix = listing ? '-listing' : ''
  return JSON.parse(await fs.readFile(`public/catalog-products${suffix}.snapshot.json`, 'utf8'))
}

const [feed, listing] = await Promise.all([loadFeed(), loadFeed(true)])
assert(feed.items?.length > 0, 'Expected catalog products')
assert.equal(listing.items.length, feed.items.length, 'Expected the same products in both feeds')
const cards = new Map(listing.items.map((item) => [item.slug, item]))
const mediaUrl = (media) => media?.fallbackSrc || media?.src
const handoffModels = new Map(Object.entries({
  davos: 'RELAX_Davos',
  'davos-mix': 'RELAX_Davos_Mix',
  discovery: 'RELAX_Discovery',
  elio: 'RELAX_Elio',
  evolution: 'FLEXI_Evolution',
  galaksi: 'RELAX_Galaxi',
  grand: 'FLEXI_Grand',
  gravity: 'TREND_Gravity',
  imperio: 'RELAX_Imperio',
  imprint: 'RELAX_Imprint',
  lider: 'TREND_Leader',
  luxor: 'RELAX_Luxor',
  magic: 'TREND_Magic',
  'premier-lux': 'RELAX_Premier_Lux',
  'supreme-grey-soft': 'TREND_Supreme',
}))
for (const slug of handoffModels.keys()) {
  assert(cards.has(slug), `Missing handoff model ${slug}`)
}

const claims = new Map()
const duplicates = []
for (const product of feed.items) {
  assert(cards.has(product.slug), `Missing listing card for ${product.slug}`)
  const gallery = product.gallery || []
  assert.equal(mediaUrl(cards.get(product.slug).gallery?.[0]), mediaUrl(gallery[0]), `Wrong listing image for ${product.slug}`)
  const prefix = handoffModels.get(product.slug)
  if (prefix) {
    assert.equal(gallery.length, 4, `${product.slug}: expected four distinct gallery slots`)
    for (const [media, code] of [
      [gallery[0], 'v3_05'], [gallery[1], 'v1_04'],
      [product.pageCoverDesktop, 'v1_01'], [product.pageCoverMobile, 'v1_01'],
    ]) {
      assert(mediaUrl(media)?.startsWith(`/uploads/${prefix}_canonical_${code}_`), `${product.slug}: wrong or missing ${code}`)
    }
    assert.notEqual(mediaUrl(product.pageCoverDesktop), mediaUrl(product.pageCoverMobile), `${product.slug}: cover crops must be separate`)
  }
  for (const [slot, media] of [
    ...gallery.flatMap((image, index) => prefix && index === 1 ? [] : [['gallery', image]]),
    ...(!prefix ? [['desktop cover', product.pageCoverDesktop], ['mobile cover', product.pageCoverMobile]] : []),
  ]) {
    const url = mediaUrl(media)
    if (media?.type !== 'image' || !url?.startsWith('/uploads/')) continue
    const pathname = url.split(/[?#]/)[0]
    const file = path.resolve('strapi-catalog/public/uploads', path.basename(pathname))
    const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const key = `${slot}:${info.width}x${info.height}:${crypto.createHash('sha256').update(data).digest('hex')}`
    if (claims.has(key) && claims.get(key) !== product.slug) {
      duplicates.push(`${slot}: ${claims.get(key)} and ${product.slug}`)
    } else claims.set(key, product.slug)
  }
}

assert.equal(duplicates.length, 0, `Duplicate product images:\n${duplicates.join('\n')}`)
console.log(`Checked image identity on ${feed.items.length} products`)
