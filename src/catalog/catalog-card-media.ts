import type { CatalogProduct, CatalogProductMediaItem } from './catalog-api'

/** A single source of truth for the catalogue card and its related-card preview. */
export function getCatalogListingGallery(item: CatalogProduct): CatalogProductMediaItem[] {
  const gallery = Array.isArray(item.gallery) ? item.gallery.filter(media => Boolean(media.src)) : []
  // R15 uses the uncropped widescreen master in catalogue and related cards.
  const cover = [item.pageCoverDesktop, item.pageCoverMobile]
    .find((image) => image?.type === 'image' && Boolean(image.src))
  const coverUrls = new Set([cover?.src, cover?.fallbackSrc].filter(Boolean))
  return cover
    ? [cover, ...gallery.filter(media => !coverUrls.has(media.src) && !coverUrls.has(media.fallbackSrc))]
    : gallery
}
