#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(scriptDir, '..')
const publicDir = path.join(rootDir, 'public')

const baseUrl = String(process.env.CATALOG_API_BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '')
const failures = []
const expectedProductCount = 32
let catalogFilterSlugSets = null

const requiredFilterGroups = [
  'collection',
  'size',
  'firmness',
  'type',
  'loadRange',
  'heightRange',
  'fillings',
  'features',
]

const requiredFilterSlugs = {
  collection: ['classic', 'flexi', 'relax', 'trend'],
  firmness: ['soft', 'medium', 'hard', 'dualFirmness'],
  type: ['spring', 'nospring'],
  fillings: ['memoryEffect', 'nanoFoam'],
}

async function readJson(path) {
  const url = `${baseUrl}${path}`
  let response
  try {
    response = await fetch(url)
  } catch (error) {
    failures.push(`${path}: request failed: ${error.message}`)
    return null
  }

  if (!response.ok) {
    failures.push(`${path}: expected 2xx, got ${response.status}`)
    return null
  }

  try {
    return await response.json()
  } catch (error) {
    failures.push(`${path}: invalid JSON: ${error.message}`)
    return null
  }
}

function assertList(path, value, label) {
  if (!Array.isArray(value)) {
    failures.push(`${path}: ${label} must be an array`)
    return []
  }
  if (value.length === 0) failures.push(`${path}: ${label} must not be empty`)
  return value
}

function assertOptionShape(path, groupName, options) {
  for (const option of options) {
    if (!option || typeof option !== 'object') {
      failures.push(`${path}: ${groupName} contains a non-object option`)
      continue
    }
    if (!option.slug || typeof option.slug !== 'string') {
      failures.push(`${path}: ${groupName} option is missing string slug`)
    }
    if (!option.name || typeof option.name !== 'string') {
      failures.push(`${path}: ${groupName} option ${option.slug || '(unknown)'} is missing string name`)
    }
  }
}

const filters = await readJson('/api/catalog/filters')
if (filters) {
  const groups = filters.groups && typeof filters.groups === 'object' ? filters.groups : null
  if (!groups) {
    failures.push('/api/catalog/filters: missing groups object')
  } else {
    for (const groupName of requiredFilterGroups) {
      const options = assertList('/api/catalog/filters', groups[groupName], `groups.${groupName}`)
      assertOptionShape('/api/catalog/filters', groupName, options)
    }

    for (const [groupName, slugs] of Object.entries(requiredFilterSlugs)) {
      const actualSlugs = new Set((groups[groupName] || []).map((option) => option.slug))
      for (const slug of slugs) {
        if (!actualSlugs.has(slug)) {
          failures.push(`/api/catalog/filters: groups.${groupName} missing slug ${slug}`)
        }
      }
    }

    const expectedMattressSizeSlugs = [
      '140x190',
      '140x200',
      '160x190',
      '160x200',
      '180x190',
      '180x200',
    ]
    const sizeSlugsFromFeed = (groups.size || []).map((option) => option.slug)
    if (sizeSlugsFromFeed.length !== expectedMattressSizeSlugs.length) {
      failures.push(
        `/api/catalog/filters: groups.size expected ${expectedMattressSizeSlugs.length} entries, got ${sizeSlugsFromFeed.length} (${sizeSlugsFromFeed.join(', ')})`,
      )
    }
    for (let i = 0; i < expectedMattressSizeSlugs.length; i += 1) {
      if (sizeSlugsFromFeed[i] !== expectedMattressSizeSlugs[i]) {
        failures.push(
          `/api/catalog/filters: groups.size[${i}] expected slug ${expectedMattressSizeSlugs[i]}, got ${sizeSlugsFromFeed[i] ?? '(missing)'}`,
        )
        break
      }
    }

    catalogFilterSlugSets = Object.fromEntries(
      requiredFilterGroups.map((groupName) => [
        groupName,
        new Set((groups[groupName] || []).map((option) => option.slug)),
      ]),
    )
  }
}

function checkPublishedAssortment(path, items) {
  if (items.length !== expectedProductCount || items.some((product) => product.name?.endsWith(' OLD'))) {
    failures.push(`${path}: expected the ${expectedProductCount} published catalog products without OLD entries`)
  }
}

const products = await readJson('/api/catalog/products')
if (products) {
  const items = assertList('/api/catalog/products', products.items, 'items')
  checkPublishedAssortment('/api/catalog/products', items)
  for (const product of items) {
    if (/[\r\n]/.test(product.coverDescription || '')) {
      failures.push(`/api/catalog/products: ${product.slug} has a line break in coverDescription`)
    }
    for (const field of ['firmnessSide1', 'firmnessSide2']) {
      const value = product[field]
      if (value !== null && value !== undefined && (!Number.isInteger(value) || value < 1 || value > 10)) {
        failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} has invalid ${field} ${value}`)
      }
    }
    if (!product.slug || typeof product.slug !== 'string') failures.push('/api/catalog/products: product missing slug')
    if (!product.name || typeof product.name !== 'string') failures.push('/api/catalog/products: product missing name')
    if (!product.collectionSlug || typeof product.collectionSlug !== 'string') {
      failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} missing collectionSlug`)
    }
    if (!Array.isArray(product.sizes)) {
      failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} sizes must be an array`)
    }
    if (!Array.isArray(product.fillings)) {
      failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} fillings must be an array`)
    }
    if (!Array.isArray(product.gallery)) {
      failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} gallery must be an array`)
    } else {
      const seenGallery = new Set()
      for (const item of product.gallery) {
        if (!item || typeof item !== 'object') {
          failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} gallery item must be an object`)
          continue
        }
        if (!item.type || !['image', 'video'].includes(item.type)) {
          failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} gallery item has invalid type`)
        }
        if (!item.src || typeof item.src !== 'string') {
          failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} gallery item missing src`)
        } else {
          const key = `${item.type}|${item.fallbackSrc || item.src}`
          if (seenGallery.has(key)) {
            failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} gallery has duplicate src`)
          }
          seenGallery.add(key)
          if (item.type === 'image' && Array.isArray(item.sources)) {
            for (const source of item.sources) {
              if (!source || typeof source !== 'object') {
                failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} gallery source must be an object`)
                continue
              }
              if (!source.type || typeof source.type !== 'string') {
                failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} gallery source missing type`)
              }
              if (!source.src || typeof source.src !== 'string') {
                failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} gallery source missing src`)
              }
            }
          }
          if (item.fallbackSrc && typeof item.fallbackSrc !== 'string') {
            failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} gallery item fallbackSrc must be string`)
          }
        }
      }
    }
    if ('detailGallery' in product) {
      failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} must not expose duplicate detailGallery`)
    }
    if ('bentoGallery' in product) {
      failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} must not expose legacy bentoGallery`)
    }
    if (typeof product.pageCharacteristicsViewerEnabled !== 'boolean') {
      failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} pageCharacteristicsViewerEnabled must be a boolean`)
    }
    if (!Array.isArray(product.pageCharacteristicsMedia)) {
      failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} pageCharacteristicsMedia must be an array`)
    }
    if (!Array.isArray(product.pageMaterials)) {
      failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} pageMaterials must be an array`)
    }
    for (const galleryName of ['gallery', 'pageCharacteristicsMedia']) {
      for (const item of product[galleryName] || []) {
        for (const source of item.sources || []) {
          if (source.width !== undefined && (!Number.isInteger(source.width) || source.width <= 0)) {
            failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} ${galleryName} source has invalid width`)
          }
        }
      }
    }
    if (catalogFilterSlugSets) {
      const collectionSlug = String(product.collectionSlug || '')
      const collectionOk =
        collectionSlug === 'topper'
        || catalogFilterSlugSets.collection.has(collectionSlug)
      if (!collectionOk) {
        failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} has unknown collectionSlug ${product.collectionSlug}`)
      }
      if (!catalogFilterSlugSets.firmness.has(product.firmness)) {
        failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} has unknown firmness ${product.firmness}`)
      }
      if (!catalogFilterSlugSets.type.has(product.mattressType)) {
        failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} has unknown mattressType ${product.mattressType}`)
      }
      if (!catalogFilterSlugSets.loadRange.has(product.loadRange)) {
        failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} has unknown loadRange ${product.loadRange}`)
      }
      if (!catalogFilterSlugSets.heightRange.has(product.heightRange)) {
        failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} has unknown heightRange ${product.heightRange}`)
      }
      for (const size of product.sizes || []) {
        if (!catalogFilterSlugSets.size.has(size)) {
          failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} has unknown size ${size}`)
        }
      }
      for (const filling of product.fillings || []) {
        if (!catalogFilterSlugSets.fillings.has(filling)) {
          failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} has unknown filling ${filling}`)
        }
      }
      for (const feature of product.features || []) {
        if (!catalogFilterSlugSets.features.has(feature)) {
          failures.push(`/api/catalog/products: ${product.slug || '(unknown)'} has unknown feature ${feature}`)
        }
      }
    }
  }

  const lider = items.find((product) => product.slug === 'lider')
  if (lider?.name !== 'Лидер Грей Софт' || lider?.mattressType !== 'spring' || lider?.sidedness !== 'doubleSided') {
    failures.push('lider must expose its mixed-case name and both construction types')
  }

  const relaxPlus = items.find((product) => product.slug === 'relax-plus')
  if (!relaxPlus || relaxPlus.firmnessSide1 !== 7 || relaxPlus.firmnessSide2 !== 5) {
    failures.push('/api/catalog/products: relax-plus must expose firmness scores 7/5')
  }

  const nanoFoamProducts = items.filter((product) => (product.fillings || []).includes('nanoFoam'))
  if (nanoFoamProducts.length < 5) {
    failures.push(
      `/api/catalog/products: expected at least 5 products with nanoFoam filling, got ${nanoFoamProducts.length} (${nanoFoamProducts.map((p) => p.slug).join(', ')})`,
    )
  }
  const orthoFoamLabel = (filters?.groups?.fillings || []).find((option) => option.slug === 'orthoFoam')
  if (orthoFoamLabel?.name !== 'Орто-пена') {
    failures.push(
      `/api/catalog/filters: orthoFoam label expected "Орто-пена", got ${orthoFoamLabel?.name || '(missing)'}`,
    )
  }
  const nanoFoamLabel = (filters?.groups?.fillings || []).find((option) => option.slug === 'nanoFoam')
  if (nanoFoamLabel?.name !== 'Нано-пена') {
    failures.push(
      `/api/catalog/filters: nanoFoam label expected "Нано-пена", got ${nanoFoamLabel?.name || '(missing)'}`,
    )
  }
}

const listingProducts = await readJson('/api/catalog/products?view=listing')
if (listingProducts) {
  const listingItems = assertList('/api/catalog/products?view=listing', listingProducts.items, 'items')
  checkPublishedAssortment('/api/catalog/products?view=listing', listingItems)
  if (listingProducts.view !== 'listing') {
    failures.push('/api/catalog/products?view=listing: missing view=listing marker')
  }
  for (const product of listingItems) {
    const full = (products?.items || []).find((p) => p.slug === product.slug)
    const source = (image) => image?.fallbackSrc || image?.src || null
    if (!full || JSON.stringify((product.gallery || []).map(source)) !== JSON.stringify((full.gallery || []).map(source))) {
      failures.push(`listing ${product.slug}: ordered gallery sources differ from the product`)
    }
    for (const key of ['pageCoverMobile', 'pageCoverDesktop']) {
      if (source(product[key]) !== source(full?.[key])) failures.push(`listing ${product.slug}: missing or wrong approved ${key}`)
    }
    for (const image of [...(product.gallery || []),product.pageCoverMobile,product.pageCoverDesktop].filter(Boolean)) {
      if (image.sources || image.formats) failures.push(`listing ${product.slug}: heavy responsive source data leaked`)
    }
    if (Object.hasOwn(product, 'pageCharacteristicsViewerEnabled')) {
      failures.push(`/api/catalog/products?view=listing: ${product.slug || '(unknown)'} must omit the product page viewer setting`)
    }
    if (Object.hasOwn(product, 'strapiDocumentId') || Object.hasOwn(product, 'isActive')) {
      failures.push(`/api/catalog/products?view=listing: ${product.slug || '(unknown)'} must omit full-feed identity and activity fields`)
    }
  }
  const lider = listingItems.find((product) => product.slug === 'lider')
  if (lider?.name !== 'Лидер Грей Софт' || lider?.mattressType !== 'spring' || lider?.sidedness !== 'doubleSided') {
    failures.push('lider must expose its mixed-case name and both construction types')
  }

  const orient = listingItems.find((product) => product.slug === 'orient')
  if (orient?.gallery?.[0]?.sources) {
    failures.push('/api/catalog/products?view=listing: gallery items must not include sources[]')
  }
  const fullOrient = (products?.items || []).find((product) => product.slug === 'orient')
  if (fullOrient && Array.isArray(fullOrient.gallery) && fullOrient.gallery.length > 1 && listingProducts) {
    const listingBytes = JSON.stringify(listingProducts).length
    const fullBytes = JSON.stringify(products).length
    if (listingBytes >= fullBytes) {
      failures.push('/api/catalog/products?view=listing: expected smaller payload than full feed')
    }
  }
}

const heroSlides = await readJson('/api/catalog/hero-slides')
if (heroSlides) {
  const slides = assertList('/api/catalog/hero-slides', heroSlides.slides, 'slides')
  for (const slide of slides) {
    if (!slide.type || !['image', 'video'].includes(slide.type)) {
      failures.push('/api/catalog/hero-slides: slide type must be image or video')
    }
    if (!slide.src || typeof slide.src !== 'string') {
      failures.push('/api/catalog/hero-slides: slide missing src')
    }
  }
}

const snapshotManifestPath = path.join(publicDir, 'catalog-snapshot.manifest.json')
const snapshotProductsPath = path.join(publicDir, 'catalog-products.snapshot.json')
if (!fs.existsSync(snapshotManifestPath)) {
  failures.push('public/catalog-snapshot.manifest.json missing — run npm run catalog:export-snapshot')
} else {
  try {
    const manifest = JSON.parse(fs.readFileSync(snapshotManifestPath, 'utf8'))
    if (manifest.productCount !== expectedProductCount) {
      failures.push(`catalog snapshot manifest: expected productCount = ${expectedProductCount}, got ${manifest.productCount ?? '(missing)'}`)
    }
    if (!manifest.productsSha256 || typeof manifest.productsSha256 !== 'string') {
      failures.push('catalog snapshot manifest: missing productsSha256')
    }
    if (fs.existsSync(snapshotProductsPath)) {
      const snapshotProducts = JSON.parse(fs.readFileSync(snapshotProductsPath, 'utf8'))
      const snapshotItems = assertList('catalog-products.snapshot.json', snapshotProducts.items, 'items')
      const orientSnapshot = snapshotItems.find((product) => product.slug === 'orient')
      if (!orientSnapshot) {
        failures.push('catalog-products.snapshot.json: missing orient slug')
      }
    } else {
      failures.push('public/catalog-products.snapshot.json missing — run npm run catalog:export-snapshot')
    }
  } catch (error) {
    failures.push(`catalog snapshot manifest: invalid JSON (${error.message})`)
  }
}

if (failures.length > 0) {
  console.error(failures.map((failure) => `- ${failure}`).join('\n'))
  process.exit(1)
}

console.log(`Catalog API ok: ${baseUrl}`)
