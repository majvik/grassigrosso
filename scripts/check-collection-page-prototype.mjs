#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const failures = []
const html = read('collection-page-prototype.html')
const component = read('src/components/pages/CollectionPagePrototype.tsx')
const css = read('src/components/pages/CollectionPagePrototype.module.css')

const requireText = (source, expected, label) => {
  if (!source.includes(expected)) failures.push(`Missing ${label}: ${expected}`)
}

requireText(html, 'data-react-page="collection-page-prototype"', 'React page route')
requireText(component, 'data-collection-hero', 'collection hero')
requireText(component, 'data-collection-hero-media', 'isolated parallax media layer')
requireText(component, '<p>Коллекция</p>', 'Russian collection eyebrow inside hero')
requireText(component, '<h1>{name}</h1>', 'resolved collection title inside hero')
requireText(component, 'data-collection-actions', 'collection share action')
requireText(component, 'copyCollectionLink', 'collection share behavior')
requireText(component, "window.requestAnimationFrame(updateParallax)", 'requestAnimationFrame parallax')
requireText(component, "prefers-reduced-motion: reduce", 'reduced-motion parallax guard')
requireText(component, 'data-collection-products', 'collection product list')
requireText(component, 'slotId="collection-card"', 'collection-specific responsive image slot')
requireText(component, 'getCatalogListingGallery(product)[0]', 'collection uses identical approved first frame as catalogue and related cards')
requireText(component, 'calc(100vw - 32px)', 'collection image width below the stacking breakpoint')
requireText(component, 'tags.map', 'product tags')
requireText(css, 'aspect-ratio: 21 / 9', 'wide hero ratio')
requireText(css, '.productImage {\n  display: block;\n  min-width: 0;\n  aspect-ratio: 1;', 'square product image contract')
requireText(css, 'var(--collection-parallax-y)', 'hero image parallax transform')
requireText(css, '.heroMedia img {', 'parallax scoped to hero media image')
if (css.includes('.hero img {')) failures.push('Parallax must not target every hero image, including share icons')

for (const forbidden of ['fetch(', '/api/', '/uploads/', 'usePageCms']) {
  if (component.includes(forbidden)) failures.push(`Collection prototype must stay CMS/API independent: ${forbidden}`)
}

const legacyDir = path.join(root, 'public/collection-page-prototype')
if (fs.existsSync(legacyDir) && fs.readdirSync(legacyDir, { recursive: true }).some(name => /\.(png|jpe?g|avif|webp)$/i.test(name))) {
  failures.push('Obsolete collection prototype raster files must not ship')
}
if (failures.length) {
  console.error(failures.map((failure) => `- ${failure}`).join('\n'))
  process.exit(1)
}

console.log("Collection page prototype contract ok: catalogue covers, no obsolete raster assets.")
