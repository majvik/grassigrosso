// The square media panel occupies 46% of the two-column track after padding and the gap.
export const DOWNLOAD_CATALOG_IMAGE_SIZES = [
  '(max-width: 900px) calc(100vw - 32px)',
  '(max-width: 1024px) max(360px, calc(46vw - 44.16px))',
  '(max-width: 1200px) max(360px, calc(46vw - 58.88px))',
  '(max-width: 1439px) calc(46vw - 66.24px)',
  'calc(46vw - 88.32px)',
].join(', ')
