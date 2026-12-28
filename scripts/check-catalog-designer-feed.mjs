import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

const manifestPath = process.argv[2] || 'scripts/fixtures/catalog-designer-media.json'
const api = process.argv[3] || process.env.CATALOG_API_BASE_URL
assert(manifestPath, 'Usage: node scripts/check-catalog-designer-feed.mjs <prepared-manifest.json> [local-api-base-url]')

const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'))
const [manifest, snapshot] = await Promise.all([
  readJson(manifestPath),
  readJson('public/catalog-products.snapshot.json'),
])
assert.equal(manifest.models.length, 29, 'Expected 29 designer selections')
assert.equal(new Set(manifest.models.map((model) => model.slug)).size, 29, 'Expected unique designer slugs')
assert.equal(new Set(manifest.models.map((model) => model.documentId)).size, 29, 'Expected unique Strapi document IDs')

const textFallbacks = {
  balance: { pageDescription: 'Беспружинный матрас. Высота 17 см.', coverDescription: 'Хлопковый тик, стёганный на синтепоне' },
  bliss: { pageDescription: 'Пружинный матрас. Высота 20 см.', coverDescription: 'Хлопковый тик, стёганный на синтепоне' },
  orient: { pageDescription: 'Пружинный матрас. Высота 19 см.', coverDescription: 'Хлопковый тик, стёганный на синтепоне' },
  'orient-plus': { pageDescription: 'Пружинный матрас. Высота 20 см.', coverDescription: 'Хлопковый тик, стёганный на синтепоне' },
}
const mediaUrl = (media) => media?.fallbackSrc || media?.src

function verifyFeed(feed, source) {
  assert.equal(feed.items.length, 32, `${source}: expected 32 active products`)
  const products = new Map(feed.items.map((item) => [item.slug, item]))
  assert.equal(products.size, 32, `${source}: expected 32 distinct slugs`)
  for (const { slug, documentId, coverDesktop, coverMobile, gallery } of manifest.models) {
    const product = products.get(slug)
    assert(product, `${source}: missing ${slug}`)
    assert.equal(product.strapiDocumentId, documentId, `${source}: ${slug} document ID`)
    assert.equal(mediaUrl(product.pageCoverDesktop), coverDesktop.url, `${source}: ${slug} desktop cover`)
    assert.equal(mediaUrl(product.pageCoverMobile), coverMobile.url, `${source}: ${slug} mobile cover`)
    assert.deepEqual(product.gallery.slice(0, gallery.length).map(mediaUrl), gallery.map((frame) => frame.url),
      `${source}: ${slug} designer gallery order`)
    for (const [field, expected] of Object.entries(textFallbacks[slug] || {})) {
      assert.equal(product[field], expected, `${source}: ${slug} ${field}`)
    }
  }
  return products
}

async function verifyHttpAsset({ filename, sizeBytes, format = 'webp' }) {
  const url = new URL(`/uploads/${filename}`, api)
  let response = await fetch(url, { method: 'HEAD', redirect: 'manual' })
  let size = response.headers.get('content-length')
  if ([405, 501].includes(response.status) || (response.ok && size === null)) {
    response = await fetch(url, { redirect: 'manual' })
    size = String((await response.arrayBuffer()).byteLength)
  }
  assert.equal(response.status, 200, `${filename}: HTTP status`)
  assert.equal(response.headers.get('content-type')?.split(';')[0], `image/${format}`, `${filename}: HTTP MIME type`)
  assert.equal(Number(size), sizeBytes, `${filename}: response byte size`)
}

async function verifyFile(asset, master) {
  const { filename, sizeBytes, width, height, format = 'webp' } = asset
  const bytes = await fs.readFile(path.join('strapi-catalog/public/uploads', filename))
  assert.equal(bytes.length, sizeBytes, `${filename}: local byte size`)
  const metadata = await sharp(bytes).metadata()
  const codec = metadata.format === 'heif' && metadata.compression === 'av1' ? 'avif' : metadata.format
  assert.deepEqual([metadata.width, metadata.height, codec], [width, height, format], `${filename}: decoded dimensions and format`)
  if (master) assert.equal(createHash('sha256').update(bytes).digest('hex'), asset.sha256, `${filename}: wrong master bytes`)
  if (api) await verifyHttpAsset(asset)
}

const localProducts = verifyFeed(snapshot, 'public snapshot')
if (api) {
  const response = await fetch(new URL('/api/catalog/products', api), { redirect: 'manual' })
  assert.equal(response.status, 200, 'Catalog API HTTP status')
  const servedProducts = verifyFeed(await response.json(), 'HTTP feed')
  for (const { slug } of manifest.models) {
    const served = servedProducts.get(slug)
    const saved = localProducts.get(slug)
    assert.deepEqual(served.gallery.map(mediaUrl), saved.gallery.map(mediaUrl), `${slug}: live and snapshot gallery differ`)
  }
}

const assets = manifest.models.flatMap(({ coverDesktop, coverMobile, gallery }) => [coverDesktop, coverMobile, ...gallery])
const checks = assets.map((asset) => [asset, true])
for (const { coverDesktop, coverMobile, gallery } of manifest.models) {
  const variants = [
    coverDesktop.variants.find((variant) => variant.slot === 'product-cover-desktop' && variant.density === 2 && variant.format === 'avif'),
    coverMobile.variants.find((variant) => variant.slot === 'product-cover-mobile' && variant.density === 1 && variant.format === 'webp'),
    ...(gallery.length ? [
      gallery[0].variants.find((variant) => variant.slot === 'catalog-card' && variant.density === 1 && variant.format === 'png'),
      gallery[0].variants.find((variant) => variant.slot === 'product-slider-wide' && variant.density === 2 && variant.format === 'avif'),
    ] : []),
  ]
  assert(variants.every(Boolean), 'Expected responsive desktop, mobile, catalog and gallery assets')
  checks.push(...variants.map((variant) => [variant, false]))
}
for (let index = 0; index < checks.length; index += 8) {
  await Promise.all(checks.slice(index, index + 8).map(([asset, master]) => verifyFile(asset, master)))
}
console.log(`Designer feed OK: 32 products, 29 selections, ${assets.length} masters and ${checks.length - assets.length} responsive samples${api ? ' checked over HTTP' : ''}`)
