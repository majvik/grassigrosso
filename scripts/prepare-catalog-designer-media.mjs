#!/usr/bin/env node
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { loadSlotRegistry } from './generate-responsive-media.mjs'
import raster from '../strapi-catalog/src/extensions/upload/responsive-raster.js'

const { getResponsiveRasterDimensions, resizeResponsiveRaster, writeResponsiveRaster } = raster
const formats = ['webp', 'avif', 'png']
const gallerySlots = ['catalog-card', 'product-slider', 'product-slider-wide', 'product-fullscreen', 'product-fullscreen-mobile']
const frameLabels = { wide: 'общий план', medium: 'средний план', corner: 'угол', side: 'вид сбоку', top: 'вид сверху' }
const matte = '#e7e7e7'

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function imageFormat(metadata) {
  return metadata.format === 'heif' && metadata.compression === 'av1' ? 'avif' : metadata.format
}

async function readFrame(frame) {
  assert.ok(path.isAbsolute(frame?.path || ''), 'Designer frame path must be absolute')
  const bytes = await fs.readFile(frame.path)
  assert.equal(sha256(bytes), frame.sha256, `Source checksum differs: ${frame.path}`)
  const metadata = await sharp(bytes).metadata()
  const format = imageFormat(metadata)
  assert.ok(['png', 'webp', 'jpeg', 'avif'].includes(format), `Unsupported frame format: ${format}`)
  assert.equal(format, frame.format, `Source format differs: ${frame.path}`)
  assert.equal(metadata.width, frame.width, `Source width differs: ${frame.path}`)
  assert.equal(metadata.height, frame.height, `Source height differs: ${frame.path}`)
  assert.ok(metadata.width > 0 && metadata.height > 0 && (metadata.pages || 1) === 1)
  assert.ok(!metadata.orientation || metadata.orientation === 1, `Frame orientation must be normalized: ${frame.path}`)
  if (frame.focusX != null) {
    assert.ok(typeof frame.focusX === 'number' && frame.focusX >= 0 && frame.focusX <= 100, 'Invalid horizontal focus')
  }
  if (frame.tagBounds) {
    const { left, top, width, height } = frame.tagBounds
    assert.ok([left, top, width, height].every(Number.isInteger) && left >= 0 && top >= 0
      && width > 0 && height > 0 && left + width <= frame.width && top + height <= frame.height, 'Tag bounds must fit the source')
  }
  return bytes
}

function clamp(value, lower, upper) {
  return Math.min(upper, Math.max(lower, value))
}

function frameCrop(frame, width, height, bounds) {
  const ratio = width / height
  const cropWidth = Math.max(1, Math.min(frame.width, Math.round(frame.height * ratio)))
  const cropHeight = Math.max(1, Math.min(frame.height, Math.round(frame.width / ratio)))
  const minLeft = bounds ? Math.max(0, bounds.left + bounds.width - cropWidth) : 0
  const minTop = bounds ? Math.max(0, bounds.top + bounds.height - cropHeight) : 0
  const maxLeft = Math.min(frame.width - cropWidth, bounds ? bounds.left : frame.width)
  const maxTop = Math.min(frame.height - cropHeight, bounds ? bounds.top : frame.height)
  if (minLeft > maxLeft || minTop > maxTop) return null
  return {
    left: clamp(Math.round(frame.width * (frame.focusX ?? 50) / 100 - cropWidth / 2), minLeft, maxLeft),
    top: clamp(Math.round((frame.height - cropHeight) / 2), minTop, maxTop),
    width: cropWidth,
    height: cropHeight,
  }
}

function coverMaster(bytes, frame, slot, tag) {
  // Without a measured tag boundary, retain the whole selected composition.
  const crop = tag === 'embedded' && !frame.tagBounds ? null : frameCrop(frame, slot.width, slot.height, frame.tagBounds)
  const source = sharp(bytes)
  if (!crop) {
    const { width, height } = getResponsiveRasterDimensions(frame.width, frame.height, slot.width2x, slot.height2x, 'contain')
    return resizeResponsiveRaster(source, frame.width, frame.height, width, height, 'contain').flatten({ background: matte })
  }
  const { width, height } = getResponsiveRasterDimensions(crop.width, crop.height, slot.width2x, slot.height2x)
  return source.extract(crop).resize(width, height, { fit: 'fill', withoutEnlargement: true }).flatten({ background: matte })
}

async function saveAsset({ master, frame, output, slug, role, alt, label, slots, useFocus = false }) {
  const bytes = await master.webp({ quality: 94, effort: 4 }).toBuffer()
  const hash = sha256(bytes)
  const basename = `designer-${slug}-${role}-${hash.slice(0, 16)}`
  const filename = `${basename}.webp`
  const { width, height } = await sharp(bytes).metadata()
  await fs.writeFile(path.join(output, filename), bytes)
  const variants = []
  for (const slot of slots) {
    for (const density of [1, 2]) {
      const expected = getResponsiveRasterDimensions(width, height, slot.width * density, slot.height * density, slot.fit)
      for (const format of formats) {
        const variantName = `responsive/${basename}--${slot.id}${density === 2 ? '@2x' : ''}.${format}`
        const variantPath = path.join(output, variantName)
        let pipeline = sharp(bytes)
        if (useFocus && frame.focusX != null && slot.fit === 'cover') {
          const crop = frameCrop({ width, height, focusX: frame.focusX }, expected.width, expected.height)
          pipeline = pipeline.extract(crop).resize(expected.width, expected.height, { fit: 'fill', withoutEnlargement: true })
        } else {
          pipeline = resizeResponsiveRaster(pipeline, width, height, slot.width * density, slot.height * density, slot.fit)
        }
        // Keep a lossless PNG fallback while reducing the formats normally transferred.
        if (format === 'avif') await pipeline.avif({ quality: 85, chromaSubsampling: '4:4:4', effort: 2 }).toFile(variantPath)
        else if (format === 'webp') await pipeline.webp({ quality: 92, effort: 3 }).toFile(variantPath)
        else await writeResponsiveRaster(pipeline, format, variantPath)
        const metadata = await sharp(variantPath).metadata()
        assert.deepEqual([metadata.width, metadata.height, imageFormat(metadata)], [expected.width, expected.height, format], variantName)
        variants.push({ filename: variantName, ...expected, sizeBytes: (await fs.stat(variantPath)).size, format, density, slot: slot.id })
      }
    }
  }
  return {
    filename, url: `/uploads/${filename}`, width, height, sizeBytes: bytes.length, sha256: hash,
    alt, sourceSha256: frame.sha256, tagged: label !== 'none', variants,
  }
}

async function prepareModel(model, output, registry) {
  const { slug, documentId, cover, gallery, label } = model
  const coverBytes = await readFrame(cover)
  if (label === 'overlay') assert.ok(cover.tagBounds, `${slug}: label overlay bounds are missing`)
  const name = model.model || slug
  const createCover = (role) => {
    const slot = registry.get(`product-cover-${role}`)
    return saveAsset({
      master: coverMaster(coverBytes, cover, slot, label), frame: cover, output, slug, role,
      alt: `${name} — обложка`, label, slots: [slot],
    })
  }
  const coverDesktop = await createCover('desktop')
  const coverMobile = await createCover('mobile')
  const galleryAssets = []
  for (const [index, frame] of gallery.entries()) {
    const bytes = await readFrame(frame)
    const slots = index === 0 ? [...gallerySlots, 'collection-card'] : gallerySlots
    const role = `gallery-${String(index + 1).padStart(2, '0')}`
    const frameName = frameLabels[frame.type] || `кадр ${index + 1}`
    galleryAssets.push(await saveAsset({
      master: sharp(bytes), frame, output, slug, role, alt: `${name} — ${frameName}`, label: 'none',
      slots: slots.map((slot) => registry.get(slot)), useFocus: true,
    }))
  }
  return { slug, documentId, coverDesktop, coverMobile, gallery: galleryAssets }
}

export async function prepareCatalogDesignerMedia(models, output, jobs = 2) {
  assert.ok(Array.isArray(models) && models.length, 'Expected a non-empty designer model list')
  assert.ok(Number.isInteger(jobs) && jobs >= 1 && jobs <= 8, 'Expected jobs between 1 and 8')
  const slugs = new Set()
  const documents = new Set()
  for (const { slug, documentId, label, gallery } of models) {
    assert.match(slug, /^[a-z0-9][a-z0-9-]*$/)
    assert.match(documentId, /^[a-z0-9]+$/)
    assert.ok(!slugs.has(slug) && !documents.has(documentId), `Duplicate designer model: ${slug}`)
    assert.ok(['none', 'embedded', 'overlay'].includes(label), `Unknown tag selection: ${slug}`)
    assert.ok(Array.isArray(gallery), `Gallery must be ordered: ${slug}`)
    slugs.add(slug)
    documents.add(documentId)
  }
  await fs.mkdir(path.join(output, 'responsive'), { recursive: true })
  const registry = new Map((await loadSlotRegistry()).map((slot) => [slot.id, slot]))
  const prepared = []
  const pending = models.entries()
  await Promise.all(Array.from({ length: jobs }, async () => {
    for (const [index, model] of pending) prepared[index] = await prepareModel(model, output, registry)
  }))
  const manifest = { version: 1, models: prepared }
  await fs.writeFile(path.join(output, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return manifest
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [input, output, jobs = '--jobs=2'] = process.argv.slice(2)
  if (!input || !output || !/^--jobs=[1-8]$/.test(jobs)) {
    console.error('Usage: node scripts/prepare-catalog-designer-media.mjs SOURCE.json OUTPUT_DIR [--jobs=2]')
    process.exitCode = 1
  } else {
    try {
      const source = JSON.parse(await fs.readFile(input, 'utf8'))
      const { models } = await prepareCatalogDesignerMedia(source, path.resolve(output), Number(jobs.slice(7)))
      console.log(`Prepared ${models.length} designer models and ${models.reduce((sum, item) => sum + item.gallery.length, 0)} gallery frames`)
    } catch (error) {
      console.error(error.message)
      process.exitCode = 1
    }
  }
}
