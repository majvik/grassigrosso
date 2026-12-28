import type { CatalogProduct, CatalogProductMediaItem } from './catalog-api'

/** A single source of truth for the catalogue card and its related-card preview. */
export function getCatalogListingGallery(item: CatalogProduct): CatalogProductMediaItem[] {
  const gallery = Array.isArray(item.gallery) ? item.gallery.filter(media => Boolean(media.src)) : []
  // The mobile passport cover is the approved square, tag-safe crop.
  const cover = [item.pageCoverMobile, item.pageCoverDesktop]
    .find((image) => image?.type === 'image' && Boolean(image.src))
  const coverUrls = new Set([cover?.src, cover?.fallbackSrc].filter(Boolean))
  return cover
    ? [cover, ...gallery.filter(media => !coverUrls.has(media.src) && !coverUrls.has(media.fallbackSrc))]
    : gallery
}
