import { getResponsiveMediaSlot, type ResponsiveMediaSlot } from './responsive-media-slots'
import widthOverrides from './catalog-variant-widths.json'

const catalogVariantWidths: Record<string, number[]> = widthOverrides
const losslessVersion = '?v=lossless'

export type ResponsiveUploadMetadata = {
  revision: string
  widths: Record<string, [number, number]>
}

export type ResponsiveSource = {
  type: 'image/avif' | 'image/webp' | 'image/png'
  srcSet: string
}

export type ResponsiveMediaSet = {
  slot: ResponsiveMediaSlot
  sources: ResponsiveSource[]
  fallbackSrc: string
  fallbackSrcSet: string
  width: number
  height: number
}

function splitUrl(url: string): { pathname: string; suffix: string } {
  const match = String(url || '').match(/^([^?#]*)(.*)$/)
  return { pathname: match?.[1] || '', suffix: match?.[2] || '' }
}

export function responsiveVariantBase(src: string, slotId: string): string {
  const { pathname } = splitUrl(src)
  const slash = pathname.lastIndexOf('/')
  const directory = slash >= 0 ? pathname.slice(0, slash) : ''
  const filename = slash >= 0 ? pathname.slice(slash + 1) : pathname
  const basename = filename.replace(/\.[^.]+$/, '')
  return `${directory}/responsive/${basename}--${slotId}`
}

export function placeholderVariantBase(slotId: string): string {
  return `/media-placeholders/${slotId}`
}

export function versionedResponsiveOriginal(src: string, responsive?: ResponsiveUploadMetadata): string {
  if (!src || !responsive?.revision) return src
  const { pathname, suffix } = splitUrl(src)
  const [query, hash] = suffix.split('#')
  const params = new URLSearchParams(query)
  params.set('v', responsive.revision)
  return `${pathname}?${params}${hash ? `#${hash}` : ''}`
}

export function buildResponsiveMediaSet(src: string, slotId: string, placeholder = false, byWidth = false, expandedSlotId?: string, largest = false, responsive?: ResponsiveUploadMetadata): ResponsiveMediaSet {
  const slot = getResponsiveMediaSlot(slotId)
  const base = placeholder ? placeholderVariantBase(slotId) : responsiveVariantBase(src, slotId)
  const widthsFor = (id: string) => responsive ? responsive.widths[id] : catalogVariantWidths[responsiveVariantBase(src, id)]
  const [width, width2x] = (placeholder ? undefined : widthsFor(slotId)) || [slot.width, slot.width2x]
  const detail = slot.detailSlotId && !placeholder ? getResponsiveMediaSlot(slot.detailSlotId) : undefined
  const detailWidth = detail
    ? widthsFor(detail.id)?.[1] ?? detail.width2x
    : Infinity
  const version = placeholder ? '' : `${losslessVersion}${responsive?.revision ? `-${responsive.revision}` : ''}`
  const makeSrcSet = (extension: string) => {
    const first = `${base}.${extension}${version}`
    const second = `${base}@2x.${extension}${version}`
    if (largest) return second
    if (!byWidth) return `${first} 1x, ${second} 2x`
    const candidates = new Map<number, string>([[width, first]])
    if (width2x > width && width2x < detailWidth) candidates.set(width2x, second)
    if (expandedSlotId && !placeholder) {
      const expanded = getResponsiveMediaSlot(expandedSlotId)
      const expandedBase = responsiveVariantBase(src, expandedSlotId)
      const widths = widthsFor(expandedSlotId) || [expanded.width, expanded.width2x]
      widths.forEach((value, index) => {
        if (value > width2x && !candidates.has(value)) {
          candidates.set(value, `${expandedBase}${index ? '@2x' : ''}.${extension}${version}`)
        }
      })
    }
    return [...candidates].map(([value, url]) => `${url} ${value}w`).join(', ')
  }
  return {
    slot,
    sources: [
      { type: 'image/webp', srcSet: makeSrcSet('webp') },
      { type: 'image/avif', srcSet: makeSrcSet('avif') },
      { type: 'image/png', srcSet: makeSrcSet('png') },
    ],
    fallbackSrc: `${base}${largest ? '@2x' : ''}.png${version}`,
    fallbackSrcSet: makeSrcSet('png'),
    width: slot.width,
    height: slot.height,
  }
}

export function applyResponsivePlaceholder(
  picture: HTMLPictureElement | null,
  image: HTMLImageElement,
  slotId: string,
): void {
  if (image.dataset.placeholderApplied === 'true') return
  image.dataset.placeholderApplied = 'true'
  const fallback = buildResponsiveMediaSet('', slotId, true)
  const sourceNodes = picture ? [...picture.querySelectorAll('source')] : []
  fallback.sources.forEach((source, index) => {
    const node = sourceNodes[index]
    if (!node) return
    node.type = source.type
    node.srcset = source.srcSet
  })
  image.src = fallback.fallbackSrc
  image.srcset = fallback.fallbackSrcSet
}

export function applyResponsiveOriginalFallback(
  picture: HTMLPictureElement | null,
  image: HTMLImageElement,
  originalSrc: string,
): boolean {
  const source = String(originalSrc || '').trim()
  if (!source || image.dataset.originalFallbackApplied === 'true') return false
  image.dataset.originalFallbackApplied = 'true'
  picture?.querySelectorAll('source').forEach((node) => node.removeAttribute('srcset'))
  image.removeAttribute('srcset')
  image.src = source
  return true
}

const fallbackRoots = new WeakSet<Document | Element>()

export function installResponsiveMediaFallbacks(root: Document | Element = document): void {
  const applyForImage = (image: HTMLImageElement): void => {
    const picture = image.closest<HTMLPictureElement>('picture[data-responsive-picture]')
    if (!picture) return
    if (applyResponsiveOriginalFallback(picture, image, image.dataset.originalSrc || '')) return
    applyResponsivePlaceholder(picture, image, picture.dataset.mediaSlot || 'catalog-card')
  }
  if (!fallbackRoots.has(root)) {
    fallbackRoots.add(root)
    root.addEventListener('error', (event) => {
      if (event.target instanceof HTMLImageElement) applyForImage(event.target)
    }, true)
  }
  root.querySelectorAll<HTMLImageElement>('picture[data-responsive-picture] img').forEach((image) => {
    if (image.complete && image.naturalWidth === 0) applyForImage(image)
  })
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function buildResponsivePictureHtml({
  src,
  slotId,
  alt = '',
  sizes = '100vw',
  eager = false,
  className = '',
  responsive,
}: {
  src: string
  slotId: string
  alt?: string
  sizes?: string
  eager?: boolean
  className?: string
  responsive?: ResponsiveUploadMetadata
}): string {
  const media = buildResponsiveMediaSet(src, slotId, !src, true, undefined, false, responsive)
  const sources = media.sources.map((source) => `<source type="${source.type}" srcset="${escapeHtml(source.srcSet)}" sizes="${escapeHtml(sizes)}" />`).join('')
  return `<picture data-responsive-picture data-media-slot="${escapeHtml(slotId)}">${sources}<img${className ? ` class="${escapeHtml(className)}"` : ''} data-original-src="${escapeHtml(versionedResponsiveOriginal(src, responsive))}" src="${escapeHtml(media.fallbackSrc)}" srcset="${escapeHtml(media.fallbackSrcSet)}" sizes="${escapeHtml(sizes)}" width="${media.width}" height="${media.height}" alt="${escapeHtml(alt)}" loading="${eager ? 'eager' : 'lazy'}" decoding="async"${eager ? ' fetchpriority="high"' : ''} /></picture>`
}
