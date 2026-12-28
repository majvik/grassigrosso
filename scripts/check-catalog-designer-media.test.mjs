import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import sharp from 'sharp'

import { prepareCatalogDesignerMedia } from './prepare-catalog-designer-media.mjs'

async function createFixture(context) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'catalog-designer-media-'))
  context.after(() => fs.rm(root, { recursive: true, force: true }))
  const width = 64
  const height = 36
  const tagBounds = { left: 58, top: 20, width: 4, height: 6 }
  const tag = await sharp({ create: { width: tagBounds.width, height: tagBounds.height, channels: 3, background: '#ff0000' } }).png().toBuffer()
  const file = path.join(root, 'source.png')
  await sharp({ create: { width, height, channels: 3, background: '#444444' } })
    .composite([{ input: tag, left: tagBounds.left, top: tagBounds.top }])
    .png()
    .toFile(file)
  const sha256 = createHash('sha256').update(await fs.readFile(file)).digest('hex')
  return {
    output: path.join(root, 'output'),
    frame: { path: file, sha256, width, height, format: 'png', focusX: 20, tagBounds },
  }
}

async function containsTag(file) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i] > 170 && data[i + 1] < 86 && data[i + 2] < 86) return true
  }
  return false
}

test('retains the selected tag in both cover crops and generates sized format fallbacks in gallery order', async (context) => {
  const { frame, output } = await createFixture(context)
  const source = [{
    slug: 'fixture', documentId: 'identifier', model: 'Fixture', label: 'overlay', cover: frame,
    gallery: [{ ...frame, type: 'side' }, { ...frame, type: 'corner', focusX: 80 }],
  }]
  const manifest = await prepareCatalogDesignerMedia(source, output, 1)
  const [{ coverDesktop, coverMobile, gallery }] = manifest.models
  assert.deepEqual([coverDesktop.width, coverDesktop.height], [63, 27])
  assert.deepEqual([coverMobile.width, coverMobile.height], [36, 36])
  for (const asset of [coverDesktop, coverMobile]) {
    assert.equal(asset.sourceSha256, frame.sha256)
    assert.equal(asset.tagged, true)
    assert.ok(await containsTag(path.join(output, asset.filename)), asset.filename)
    assert.equal(asset.variants.length, 6)
    assert.deepEqual(new Set(asset.variants.map(({ format }) => format)), new Set(['png', 'webp', 'avif']))
    for (const variant of asset.variants) {
      assert.ok(await containsTag(path.join(output, variant.filename)), variant.filename)
      assert.ok(variant.width <= asset.width && variant.height <= asset.height)
    }
  }
  assert.deepEqual(gallery.map(({ alt }) => alt), ['Fixture — вид сбоку', 'Fixture — угол'])
  assert.match(gallery[0].filename, /^designer-fixture-gallery-01-[a-f0-9]{16}\.webp$/)
  assert.deepEqual([gallery[0].width, gallery[0].height], [64, 36])
  assert.ok(gallery[0].variants.some(({ slot }) => slot === 'collection-card'))
  assert.ok(!gallery[1].variants.some(({ slot }) => slot === 'collection-card'))
  assert.deepEqual(await prepareCatalogDesignerMedia(source, output, 1), manifest)
})

test('rejects source claims that disagree with the actual file', async (context) => {
  const { frame, output } = await createFixture(context)
  const model = { slug: 'fixture', documentId: 'identifier', label: 'none', gallery: [] }
  await assert.rejects(prepareCatalogDesignerMedia([{ ...model, cover: { ...frame, sha256: 'wrong' } }], output), /checksum differs/)
  await assert.rejects(prepareCatalogDesignerMedia([{ ...model, cover: { ...frame, width: 100 } }], output), /width differs/)
})

test('keeps an embedded tag when no independent tag bounds are available', async (context) => {
  const { frame, output } = await createFixture(context)
  delete frame.tagBounds
  const { models: [{ coverMobile }] } = await prepareCatalogDesignerMedia([{
    slug: 'fixture', documentId: 'identifier', label: 'embedded', cover: frame, gallery: [],
  }], output, 1)
  assert.deepEqual([coverMobile.width, coverMobile.height], [64, 64])
  assert.ok(await containsTag(path.join(output, coverMobile.filename)))
})


test('embedded covers with measured label bounds are cropped without matte padding', async (context) => {
  const { frame, output } = await createFixture(context)
  const { models: [{ coverDesktop, coverMobile }] } = await prepareCatalogDesignerMedia([{
    slug: 'fixture', documentId: 'identifier', label: 'embedded', cover: frame, gallery: [],
  }], output, 1)
  assert.deepEqual([coverDesktop.width, coverDesktop.height], [63, 27])
  assert.deepEqual([coverMobile.width, coverMobile.height], [36, 36])
  for (const asset of [coverDesktop, coverMobile]) {
    assert.ok(await containsTag(path.join(output, asset.filename)))
    const { data, info } = await sharp(path.join(output, asset.filename)).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const pixel = (x,y) => data[(y * info.width + x) * info.channels]
    for (const [x,y] of [[0,0],[0,info.height-1],[info.width-1,0],[info.width-1,info.height-1]]) assert.ok(pixel(x,y) < 120, 'unexpected grey matte')
  }
})
