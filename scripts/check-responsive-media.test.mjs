import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import sharp from 'sharp'

import { generateResponsiveVariants, generateSlotPlaceholders, loadSlotRegistry } from './generate-responsive-media.mjs'

test('slot registry has unique ids and exact 1x/2x dimensions', async () => {
  const slots = await loadSlotRegistry()
  assert.ok(slots.length >= 6)
  assert.equal(new Set(slots.map((slot) => slot.id)).size, slots.length)
  for (const slot of slots) {
    assert.ok(slot.width > 0 && slot.height > 0)
    assert.equal(slot.width2x, slot.width * 2)
    assert.equal(slot.height2x, slot.height * 2)
  }
})

test('generator writes the same resized pixels in avif, webp and png at 1x and 2x', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grassigrosso-responsive-'))
  context.after(() => fs.rm(root, { recursive: true, force: true }))
  const source = path.join(root, 'source.png')
  const raw = { width: 127, height: 97, channels: 4 }
  const pixels = Buffer.from(Array.from({ length: raw.width * raw.height * raw.channels }, (_, index) =>
    (index * 31 + Math.floor(index / 11) * 17) % 256))
  await sharp(pixels, { raw }).png().toFile(source)

  const result = await generateResponsiveVariants({ source, outputDir: root, basename: 'sample', width: 53, height: 33 })
  assert.equal(result.outputs.length, 6)
  for (const density of [1, 2]) {
    const expected = await sharp(source).resize(53 * density, 33 * density, { kernel: 'lanczos3' }).raw().toBuffer()
    for (const format of ['avif', 'webp', 'png']) {
      const file = path.join(root, `sample${density === 2 ? '@2x' : ''}.${format}`)
      const metadata = await sharp(file).metadata()
      assert.equal(metadata.width, 53 * density)
      assert.equal(metadata.height, 33 * density)
      assert.equal(Buffer.compare(await sharp(file).raw().toBuffer(), expected), 0, file)
    }
  }
})

test('generator does not rasterize svg and caps variants to source pixels', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grassigrosso-responsive-'))
  context.after(() => fs.rm(root, { recursive: true, force: true }))
  const svg = path.join(root, 'cover.svg')
  await fs.writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>')
  await assert.rejects(() => generateResponsiveVariants({ source: svg, outputDir: root, basename: 'svg', width: 50, height: 50 }), /svg/i)

  const small = path.join(root, 'small.png')
  await sharp({ create: { width: 200, height: 100, channels: 4, background: '#aaa' } }).png().toFile(small)
  const result = await generateResponsiveVariants({ source: small, outputDir: root, basename: 'small-output', width: 160, height: 90 })
  for (const file of result.outputs) {
    const { width, height } = await sharp(file).metadata()
    assert.deepEqual([width, height], file.includes('@2x') ? [178, 100] : [160, 90])
  }
})

test('stale outputs are regenerated and placeholders include raster and svg slots', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grassigrosso-responsive-'))
  context.after(() => fs.rm(root, { recursive: true, force: true }))
  const source = path.join(root, 'source.png')
  await sharp({ create: { width: 800, height: 480, channels: 4, background: '#999' } }).png().toFile(source)
  await generateResponsiveVariants({ source, outputDir: root, basename: 'stale', width: 300, height: 180 })
  const output = path.join(root, 'stale.png')
  const first = (await fs.stat(output)).mtimeMs
  await new Promise((resolve) => setTimeout(resolve, 20))
  await sharp({ create: { width: 800, height: 480, channels: 4, background: '#777' } }).png().toFile(source)
  await generateResponsiveVariants({ source, outputDir: root, basename: 'stale', width: 300, height: 180 })
  assert.ok((await fs.stat(output)).mtimeMs > first)

  const generated = await generateSlotPlaceholders(root)
  assert.ok(generated.some((file) => file.endsWith('.avif')))
  assert.ok(generated.some((file) => file.endsWith('@2x.webp')))
  assert.ok(generated.some((file) => file.endsWith('.png')))
  assert.ok(generated.some((file) => file.endsWith('product-cover-desktop.svg')))
  assert.ok(generated.some((file) => file.endsWith('product-cover-mobile.svg')))
})
