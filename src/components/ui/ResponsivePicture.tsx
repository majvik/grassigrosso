import { useMemo, useRef, type ReactEventHandler } from 'react'

import { applyResponsiveOriginalFallback, applyResponsivePlaceholder, buildResponsiveMediaSet, versionedResponsiveOriginal, type ResponsiveUploadMetadata } from '@/media/responsive-media'

const NARROW_MEDIA_QUERY = '(max-width: 540px)'

export function ResponsivePicture({
  src,
  slotId,
  mobileSlotId,
  wideSlotId,
  expandedSlotId,
  largest = false,
  responsive,
  alt = '',
  sizes,
  eager = false,
  className,
  catalogFallback = false,
  onLoad,
}: {
  src: string
  slotId: string
  mobileSlotId?: string
  wideSlotId?: string
  expandedSlotId?: string
  largest?: boolean
  responsive?: ResponsiveUploadMetadata
  alt?: string
  sizes?: string
  eager?: boolean
  className?: string
  catalogFallback?: boolean
  onLoad?: ReactEventHandler<HTMLImageElement>
}) {
  const pictureRef = useRef<HTMLPictureElement>(null)
  const original = versionedResponsiveOriginal(src, responsive)
  const media = useMemo(() => buildResponsiveMediaSet(src, slotId, catalogFallback && !src, Boolean(sizes), expandedSlotId, largest, responsive), [src, slotId, catalogFallback, sizes, expandedSlotId, largest, responsive])

  const mobile = useMemo(() => mobileSlotId
    ? buildResponsiveMediaSet(src, mobileSlotId, catalogFallback && !src, Boolean(sizes), undefined, largest, responsive)
    : null, [src, mobileSlotId, catalogFallback, sizes, largest, responsive])
  const wide = useMemo(() => wideSlotId && src
    ? buildResponsiveMediaSet(src, wideSlotId, false, Boolean(sizes), undefined, false, responsive)
    : null, [src, wideSlotId, sizes, responsive])

  return (
    <picture ref={pictureRef} data-responsive-picture data-media-slot={slotId}>
      {mobile?.sources.map((source) => (
        <source key={source.type} media={NARROW_MEDIA_QUERY} type={source.type} srcSet={source.srcSet} sizes={sizes} />
      ))}
      {wide?.sources.map((source) => (
        <source key={source.type} media="(width > 540px)" type={source.type} srcSet={source.srcSet} sizes={sizes} />
      ))}
      {media.sources.map((source) => (
        <source key={source.type} type={source.type} srcSet={source.srcSet} sizes={sizes} />
      ))}
      <img
        className={className}
        data-original-src={original}
        src={media.fallbackSrc}
        srcSet={media.fallbackSrcSet}
        sizes={sizes}
        width={media.width}
        height={media.height}
        alt={alt}
        loading={eager ? 'eager' : 'lazy'}
        fetchPriority={eager ? 'high' : 'auto'}
        decoding="async"
        onLoad={onLoad}
        onError={catalogFallback ? (event) => {
          if (applyResponsiveOriginalFallback(pictureRef.current, event.currentTarget, original)) return
          applyResponsivePlaceholder(pictureRef.current, event.currentTarget,
            mobileSlotId && window.matchMedia(NARROW_MEDIA_QUERY).matches ? mobileSlotId : slotId)
        } : undefined}
      />
    </picture>
  )
}
