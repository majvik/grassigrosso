#!/usr/bin/env node
// Recreate the first catalogue-card image for each approved designer model.
// Usage: node scripts/prepare-catalog-selected-listing-covers.mjs [--verify]
// Source: already approved, 16:9 coverDesktop masters; never crops or upscales.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { loadSlotRegistry } from './generate-responsive-media.mjs'
import { writeResponsiveRaster } from '../strapi-catalog/src/extensions/upload/responsive-raster.js'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const uploads = path.join(repo, 'strapi-catalog/public/uploads')
const responsive = path.join(uploads, 'responsive')
const fixture = path.join(repo, 'scripts/fixtures/catalog-designer-media.json')
const args = process.argv.slice(2)
assert.ok(!args.length || args.length === 1 && args[0] === '--verify', 'Expected no arguments or --verify')
const verify = args[0] === '--verify'
const { models } = JSON.parse(await fs.readFile(fixture, 'utf8'))
assert.equal(models.length, 30, 'Expected 30 approved designer covers')
const slot = (await loadSlotRegistry()).find(({ id }) => id === 'catalog-card')
assert.ok(slot && slot.width / slot.height === 16/9, 'Expected a 16:9 catalogue card')
assert.equal(new Set(models.map(({ coverDesktop }) => coverDesktop.filename)).size, models.length)
if (!verify) await fs.mkdir(responsive, { recursive: true })
sharp.concurrency(1)
let checked = 0
let encoded = 0
const entries = models.values()
await Promise.all(Array.from({ length: 5 }, async () => {
  for (const { slug, coverDesktop } of entries) {
    const { filename, sha256, width, height } = coverDesktop
    assert.match(filename, /^[a-z0-9][a-z0-9-]*\.(?:png|jpg|webp|avif)$/, slug)
    const source = await fs.readFile(path.join(uploads, filename))
    assert.equal(createHash('sha256').update(source).digest('hex'), sha256, slug)
    const master = await sharp(source).metadata()
    assert.deepEqual([master.width, master.height], [width, height], slug)
    assert.ok(Math.abs(width/height-16/9)<0.01 && width >= slot.width2x, `Approved master is not full-size 16:9: ${slug}`)
    for (const density of [1, 2]) for (const format of ['avif', 'webp', 'png']) {
      const expected = slot.width * density
      const expectedHeight = slot.height * density
      const stem = `${path.parse(filename).name}--${slot.id}${density === 2 ? '@2x' : ''}`
      const output = path.join(responsive, `${stem}.${format}`)
      const exists = await fs.stat(output).then(file => file.isFile(), () => false)
      if (!exists) {
        assert.ok(!verify, `Missing ${output}`)
        const resize = sharp(source).resize(expected, expectedHeight, { fit: 'inside', withoutEnlargement: true, kernel: 'lanczos3' })
        if (format === 'png') await writeResponsiveRaster(resize, format, output)
        else {
          const tmp = `${output}.${randomUUID()}.tmp`
          try {
            if (format === 'avif') resize.avif({ quality: 85, chromaSubsampling: '4:4:4', effort: 2 })
            else resize.webp({ quality: 92, effort: 3 })
            await resize.toFile(tmp)
            await fs.rename(tmp, output)
          } finally {
            await fs.rm(tmp, { force: true })
          }
        }
        encoded++
      }
      const m = await sharp(output, { failOn: 'error' }).metadata()
      const codec = m.format === 'heif' && m.compression === 'av1' ? 'avif' : m.format
      assert.deepEqual([m.width, m.height, codec], [expected, expectedHeight, format], output)
      await sharp(output, { failOn: 'error' }).raw().toBuffer()
      checked++
    }
  }
}))
assert.equal(checked, models.length * 6)
console.log(JSON.stringify({ covers: models.length, checked, encoded, dimensions: [slot.width, slot.width2x], crop: false }))
