#!/usr/bin/env node
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cleanupChromeSession, delay, startCatalogChromeSession } from './lib/catalog-chrome-session.mjs'
import { shouldRunBrowserSmoke } from './lib/catalog-smoke-env.mjs'

const baseUrl = String(process.env.CATALOG_UI_BASE_URL || 'http://127.0.0.1:5174').replace(/\/+$/, '')
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
const { models } = fixture('catalog-passport-content')
const { assets } = fixture('catalog-passport-assets')
const coverById = new Map(fixture('catalog-designer-media').models.map((model) => [model.documentId, model.coverMobile.filename]))
const expected = new Map(models.map(({ slug, documentId, interiors, gallery }) => [
  slug,
  [coverById.get(documentId), ...interiors, ...gallery.map(({ source }) => assets[source].filename)],
]))
const retainedSlugs = ['aspect', 'premier', 'relax-trend']
const cardSelector = '[data-catalog-card-media][data-product-slug]'
let session

for (const [slug, names] of expected) {
  assert.ok(names.every(Boolean), `${slug}: source master missing`)
  assert.equal(new Set(names).size, names.length, `${slug}: repeated source master in expected card sequence`)
}

async function waitFor(label, expression, timeout = 10000) {
  const end = Date.now() + timeout
  do {
    const value = await session.cdp.evaluate(expression, Math.max(1000, end - Date.now()))
    if (value) return value
    await delay(100)
  } while (Date.now() < end)
  throw new Error(`${label}: timed out`)
}

async function revealAllCards() {
  const count = `document.querySelectorAll(${JSON.stringify(cardSelector)}).length`
  await waitFor('initial listing cards visible', `${count} > 0
    && (!document.getElementById('preloader') || document.getElementById('preloader').classList.contains('hidden'))`, 30000)
  for (let step = 0; step < 8; step++) {
    const before = await session.cdp.evaluate(count)
    if (before === 32) return
    await session.cdp.evaluate(`(async () => {
      // Re-arm the observer even if an appended batch left the sentinel in its root margin.
      window.scrollTo({ top: 0, behavior: 'instant' })
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      document.querySelector('.catalogue-new-infinite-sentinel')?.scrollIntoView({ block: 'center', behavior: 'instant' })
    })()`)
    await waitFor(`listing reveals another batch after ${before} cards`, `${count} > ${before}`)
  }
  throw new Error(`expected 32 cards; got ${await session.cdp.evaluate(count)}`)
}

async function assertSources(label) {
  const cards = await session.cdp.evaluate(`[...document.querySelectorAll(${JSON.stringify(cardSelector)})].map((card) => ({
    slug: card.dataset.productSlug,
    paths: JSON.parse(card.dataset.catalogGallery).map((item) => new URL(item.fallbackSrc || item.src, location.href).pathname),
    dots: card.querySelectorAll('[data-catalog-gallery-dot]').length,
    hydrated: card.querySelectorAll('[data-catalog-gallery-slide]:not([data-media-deferred]) picture').length,
    active: card.querySelector('[data-catalog-gallery-slide].is-active')?.getAttribute('data-catalog-gallery-slide'),
  }))`)
  assert.equal(cards.length, 32, label)
  assert.equal(new Set(cards.map(({ slug }) => slug)).size, 32, `${label}: duplicate card`)
  const errors = []
  for (const { slug, paths, dots, hydrated, active } of cards) {
    const files = expected.get(slug)
    if (!files) {
      if (!retainedSlugs.includes(slug) || paths.length !== 1 || dots !== 0 || !paths[0].startsWith('/uploads/')) {
        errors.push(`${slug}: unexpected replacement for legacy photo`)
      }
      continue
    }
    const next = files.map((name) => `/uploads/${name}`)
    if (JSON.stringify(paths) !== JSON.stringify(next)) {
      errors.push(`${slug}: first frame ${paths[0] || '(none)'}, expected ${next[0]}; ${paths.length}/${next.length} frames`)
    }
    if (dots !== next.length || active !== '0' || hydrated !== 1) {
      errors.push(`${slug}: ${dots} dots, active ${active}, ${hydrated} hydrated; expected ${next.length}, 0, 1`)
    }
  }
  assert.equal(errors.length, 0, `${label}:\n${errors.join('\n')}`)
}

async function assertLoadedFrame(slug, index, filename, click = false) {
  const card = `document.querySelector('[data-catalog-card-media][data-product-slug="${slug}"]')`
  await session.cdp.evaluate(`(() => {
    const card = ${card}
    card.scrollIntoView({ block: 'center', behavior: 'instant' })
    if (${click}) card.querySelector('[data-catalog-gallery-dot="${index}"]').click()
  })()`)
  const stem = filename.replace(/\.[^.]+$/, '')
  try {
    await waitFor(`${slug} slide ${index + 1} loads an exact catalog-card variant`, `(() => {
      const card = ${card}
      const frame = card?.querySelector('[data-catalog-gallery-slide="${index}"].is-active')
      const image = frame?.querySelector('picture[data-media-slot="catalog-card"] img')
      return image?.complete && image.naturalWidth > 0
        && getComputedStyle(image).objectFit === 'cover'
        && Math.abs(image.getBoundingClientRect().width - frame.getBoundingClientRect().width) <= 1
        && Math.abs(image.getBoundingClientRect().height - frame.getBoundingClientRect().height) <= 1
        && image.dataset.placeholderApplied !== 'true' && image.dataset.originalFallbackApplied !== 'true'
        && new URL(image.currentSrc, location.href).pathname.startsWith(${JSON.stringify(`/uploads/responsive/${stem}--catalog-card`)})
        && location.pathname === '/catalog' && !location.search
    })()`)
  } catch (error) {
    const state = await session.cdp.evaluate(`(() => {
      const active = ${card}?.querySelector('[data-catalog-gallery-slide].is-active')
      const image = active?.querySelector('img')
      return { viewport: innerWidth, active: active?.dataset.catalogGallerySlide, src: image?.currentSrc, route: location.pathname + location.search }
    })()`)
    throw new Error(`${error.message} (${click ? 'dot' : 'active frame'}; ${JSON.stringify(state)})`)
  }
}

async function assertMobileSwipe() {
  // In the disposable browser profile, use the site's necessary-only choice
  // so its floating banner cannot intercept a real touch on the carousel.
  await session.cdp.evaluate(`document.querySelector('[data-cookie-necessary]')?.click()`)
  await waitFor('cookie banner no longer covers the carousel', `!document.querySelector('[data-cookie-necessary]')`)
  const [slug, frames] = expected.entries().next().value
  await assertLoadedFrame(slug, 0, frames[0], true)
  const bounds = await session.cdp.evaluate(`(() => {
    const viewport = document.querySelector('[data-catalog-card-media][data-product-slug="${slug}"] [data-catalog-gallery-viewport]')
    const { left, width, top, height } = viewport.getBoundingClientRect()
    const points = { start: left + width * 0.75, end: left + width * 0.3, y: top + height / 2 }
    return { ...points, hit: viewport.contains(document.elementFromPoint(points.start, points.y)) }
  })()`)
  assert.ok(bounds.hit, 'mobile swipe must start over the actual gallery viewport')
  const send = (type, x) => session.cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: x == null ? [] : [{ x, y: bounds.y }],
  })
  await send('touchStart', bounds.start)
  await send('touchMove', bounds.end)
  await send('touchEnd', null)
  await assertLoadedFrame(slug, 1, frames[1])
}

try {
  if (!shouldRunBrowserSmoke(baseUrl)) {
    console.log(`Catalog listing-photo smoke skipped for remote deploy: ${baseUrl}/catalog`)
  } else {
    session = await startCatalogChromeSession(baseUrl)
    const { identifier } = await session.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        sessionStorage.removeItem('catalog:products:full:v2')
        const fetchOriginal = window.fetch.bind(window)
        const held = new Promise((resolve) => { window.__releaseCatalogFullFeed = resolve })
        window.fetch = async (input, options) => {
          if (typeof input === 'string' && input === '/api/catalog/products') {
            window.__requestedCatalogFullFeed = true
            await held
          }
          return fetchOriginal(input, options)
        }
      })()`,
    })
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      await session.cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 540 })
      await session.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: width < 540 })
      await session.cdp.send('Page.navigate', { url: `${baseUrl}/catalog` })
      await waitFor('cold listing wrapper installed', 'window.__requestedCatalogFullFeed === true')
      await revealAllCards()
      await assertSources(`${width}px, slim feed`)
      await session.cdp.evaluate(`(() => {
        window.__coldCatalogCard = document.querySelector(${JSON.stringify(cardSelector)})
        window.__releaseCatalogFullFeed()
      })()`)
      await waitFor('full feed merged into listing', `(() => {
        const firstCard = document.querySelector(${JSON.stringify(cardSelector)})
        const stored = JSON.parse(sessionStorage.getItem('catalog:products:full:v2') || 'null')
        return firstCard && !window.__coldCatalogCard?.isConnected && stored?.items?.length === 32
      })()`)
      await revealAllCards()
      await assertSources(`${width}px, merged full feed`)
      for (const [slug, frames] of expected) {
        await assertLoadedFrame(slug, 0, frames[0])
        await assertLoadedFrame(slug, 1, frames[1], true)
        const last = frames.length - 1
        if (last > 1) await assertLoadedFrame(slug, last, frames[last], true)
      }
      if (width < 540) await assertMobileSwipe()
      console.log(`${width}px: 32 cards, 169 source-ordered frames, 29 decoded covers and interactive galleries`)
    }
    await session.cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
    const { identifier: offlineFixture } = await session.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        for (const view of ['listing', 'full']) {
          sessionStorage.removeItem('catalog:products:' + view + ':v2')
          sessionStorage.setItem('catalog:products:' + view, JSON.stringify({
            items: [{ slug: 'obsolete-one-photo-cache', name: 'Obsolete cache' }],
          }))
        }
        const fetchOriginal = window.fetch.bind(window)
        window.__catalogSnapshotsRequested = []
        window.fetch = (input, options) => {
          if (typeof input === 'string') {
            if (input.startsWith('/api/catalog/products')) return Promise.reject(new Error('simulated outage'))
            if (input.startsWith('/catalog-products') && input.endsWith('.snapshot.json')) {
              window.__catalogSnapshotsRequested.push(input)
            }
          }
          return fetchOriginal(input, options)
        }
      })()`,
    })
    await session.cdp.send('Page.navigate', { url: `${baseUrl}/catalog` })
    await waitFor('offline client requests both current snapshots instead of stale one-photo session cache',
      'new Set(window.__catalogSnapshotsRequested || []).size === 2')
    await revealAllCards()
    await assertSources('offline snapshot fallback with stale previous-session cache')
    await session.cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: offlineFixture })
    console.log('Offline snapshot fallback: 32 cards ignore stale one-photo browser caches')
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  if (session) {
    cleanupChromeSession({ ...session, onCleanup: () => session.cdp.failPending('Listing-photo runner cleaned up') })
  }
}
