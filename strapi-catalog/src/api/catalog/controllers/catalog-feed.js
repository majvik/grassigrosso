'use strict';

const {
  buildProductGallery,
  itemFromLegacyMedia,
} = require('../utils/build-product-gallery');
const { DEFAULT_CATALOG_LISTING_SECTIONS } = require('../utils/seed-catalog-listing');

module.exports = {
  async index(ctx) {
    const normalizeStringList = (value) => {
      if (Array.isArray(value)) return value.map((item) => String(item || '').trim()).filter(Boolean)
      const single = String(value || '').trim()
      return single ? [single] : []
    };

    const normalizeDimensionValue = (value) => {
      const raw = String(value || '').trim()
      const match = raw.match(/\d+/)
      return match ? match[0] : raw
    };
    const normalizeSizeValue = (value) => {
      const raw = String(value || '').trim().toLowerCase()
      if (!raw) return ''
      const match = raw.match(/(\d+)\D+(\d+)/)
      if (!match) return ''
      return `${match[1]}x${match[2]}`
    }
    const filterToAllowedSizes = (list, allowedSizeSlugs) => {
      const out = []
      for (const slug of list) {
        const s = normalizeSizeValue(slug)
        if (s && allowedSizeSlugs.has(s)) out.push(s)
      }
      return [...new Set(out)]
    }
    const mapFirmness = (value) => {
      const raw = String(value || '').trim().toLowerCase()
      if (raw === 'мягкий') return 'soft'
      if (raw === 'средний') return 'medium'
      if (raw === 'жесткий') return 'hard'
      if (raw === 'разная жесткость сторон' || raw === 'разная_жесткость_сторон') return 'dualFirmness'
      return raw
    }
    const mapMattressType = (value) => {
      const raw = String(value || '').trim().toLowerCase()
      if (raw === 'пружинный') return 'spring'
      if (raw === 'беспружинный') return 'nospring'
      if (raw === 'топер') return 'topper'
      if (raw === 'двухсторонние') return 'doubleSided'
      if (raw === 'односторонние') return 'singleSided'
      return raw
    }
    const mapLoadRange = (value) => {
      const raw = String(value || '').trim()
      const dict = {
        'до_90_кг': 'upTo120',
        'до_110_кг': 'upTo120',
        'до_130_кг': 'upTo160',
        'до_150_кг': 'upTo160',
        'свыше_150_кг': 'over160',
        'до_120_кг': 'upTo120',
        'до_160_кг': 'upTo160',
        'до_180_кг': 'upTo180',
        'свыше_160_кг': 'over160',
        'свыше_180_кг': 'over160',
      }
      return dict[raw] || raw
    }
    const normalizeProductLoadRangeSlug = (slug, maxLoadKg) => {
      const s = String(slug || '').trim()
      const m = Number(maxLoadKg || 0)
      if (s === 'over160' && m > 0 && m <= 180) return 'upTo180'
      return s
    }
    const mapHeightRange = (value) => {
      const raw = String(value || '').trim()
      const dict = {
        'низкий': 'low',
        'средний': 'mid',
        'высокий': 'high',
        'компактные_до_16_см': 'low',
        'средние_16_20_см': 'mid',
        'средние_16_22_см': 'mid',
        'высокие_свыше_20_см': 'high',
        'высокие_от_23_см': 'high',
      }
      return dict[raw] || raw
    }
    const mapFilling = (value) => {
      const raw = String(value || '').trim()
      const dict = {
        'кокос': 'coir',
        'латекс': 'latex',
        'орто_пена': 'orthoFoam',
        'с_эффектом_памяти': 'memoryEffect',
        'нано_пена': 'nanoFoam',
        'форплит': 'forplit',
      }
      return dict[raw] || raw
    }
    const mapFeature = (value) => {
      const raw = String(value || '').trim()
      const dict = {
        'съемный_чехол': 'removableCover',
        'зима_лето': 'winterSummer',
        'усиленный_периметр': 'edgeSupport',
      }
      return dict[raw] || raw
    }

    const [rows, mattressSizeRows] = await Promise.all([
      strapi.db.query('api::product.product').findMany({
        where: { is_active: true },
        populate: {
          collection: { populate: ['page_cover_desktop', 'page_cover_mobile'] },
          tags: true,
          media: true,
          gallery: {
            populate: ['slide_image', 'slide_video', 'poster'],
          },
          page_cover_desktop: true,
          page_cover_mobile: true,
          page_cover_location: true,
          page_characteristics_media: true,
          page_materials: {
            populate: ['image'],
          },
          features: true,
          sizes: true,
          firmness_option: true,
          mattress_type_option: true,
          load_range_option: true,
          height_range_option: true,
          filling_options: true,
        },
        orderBy: [{ sort_order: 'asc' }, { id: 'asc' }]
      }),
      strapi.db.query('api::mattress-size.mattress-size').findMany({
        orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
      }),
    ]);
    const allowedSizeSlugs = new Set(
      (Array.isArray(mattressSizeRows) ? mattressSizeRows : [])
        .map((row) => normalizeSizeValue(row?.slug || row?.name || ''))
        .filter(Boolean),
    )

    const normalizeFeatures = (value) => {
      const rows = Array.isArray(value) ? value : []
      return rows
        .map((row) => {
          const slug = String(row?.slug || '').trim()
          if (slug) return slug
          const name = String(row?.name || '').trim()
          const mapByName = {
            'Съемный чехол': 'removableCover',
            'Эффект зима-лето': 'winterSummer',
            'Усиленный периметр': 'edgeSupport',
          }
          return mapByName[name] || ''
        })
        .filter(Boolean)
    }

    const buildSizesFromLegacy = (row) => {
      const widths = normalizeStringList(row.widths).map(normalizeDimensionValue)
      const lengths = normalizeStringList(row.lengths).map(normalizeDimensionValue)
      const result = []
      widths.forEach((width) => {
        lengths.forEach((length) => {
          const size = normalizeSizeValue(`${width}x${length}`)
          if (size && allowedSizeSlugs.has(size)) result.push(size)
        })
      })
      return [...new Set(result)]
    }

    const items = rows.map((row) => {
      const { gallery, imageUrl, imageAlt } = buildProductGallery(row);
      const pageCharacteristicsMedia = (Array.isArray(row.page_characteristics_media) ? row.page_characteristics_media : [])
        .map((media) => itemFromLegacyMedia(media, '', `${row.name || 'Товар'} — характеристики`))
        .filter(Boolean);
      const pageMaterials = (Array.isArray(row.page_materials) ? row.page_materials : [])
        .map((item) => ({
          image: itemFromLegacyMedia(item?.image, '', item?.title || row.name || 'Материал'),
          title: String(item?.title || '').trim(),
          lead: String(item?.lead || '').trim(),
          description: String(item?.description || '').trim(),
        }))
        .filter((item) => item.image);
      const mattressType = row.mattress_type_option?.slug || mapMattressType(row.mattress_type || '');
      const sidedness = { двусторонний: 'doubleSided', односторонний: 'singleSided' }[row.sidedness];
      const collectionPageCoverDesktop = itemFromLegacyMedia(row.collection?.page_cover_desktop, '', row.collection?.name);
      const collectionPageCoverMobile = itemFromLegacyMedia(row.collection?.page_cover_mobile, '', row.collection?.name);
      const collectionSlugFromRelation = row.collection?.slug || '';
      const collectionSlug = collectionSlugFromRelation
        || (mattressType === 'topper' ? 'topper' : '');
      return {
      strapiDocumentId: row.documentId || '',
      commerceKey: row.commerce_key || '',
      name: row.name || '',
      slug: row.slug || '',
      collectionName: row.collection?.name || '',
      collectionSlug,
      firmness: row.firmness_option?.slug || mapFirmness(row.firmness || ''),
      firmnessSide1: Number.isInteger(row.firmness_side1) ? row.firmness_side1 : null,
      firmnessSide2: Number.isInteger(row.firmness_side2) ? row.firmness_side2 : null,
      mattressType,
      ...(collectionPageCoverDesktop && { collectionPageCoverDesktop }),
      ...(collectionPageCoverMobile && { collectionPageCoverMobile }),
      ...(sidedness && { sidedness }),
      heightCm: Number(row.height_cm || 0),
      maxLoadKg: Number(row.max_load_kg || 0),
      priceRub: (() => {
        const n = Number(row.price_rub);
        return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
      })(),
      loadRange: normalizeProductLoadRangeSlug(
        row.load_range_option?.slug || mapLoadRange(row.load_range || ''),
        Number(row.max_load_kg || 0),
      ),
      heightRange: row.height_range_option?.slug || mapHeightRange(row.height_range || ''),
      sizes: (() => {
        const relationSizes = Array.isArray(row.sizes)
          ? filterToAllowedSizes(
            row.sizes.map((sizeRow) =>
              normalizeSizeValue(sizeRow?.name || sizeRow?.slug || ''),
            ),
            allowedSizeSlugs,
          )
          : []
        const legacy = filterToAllowedSizes(buildSizesFromLegacy(row), allowedSizeSlugs)
        const merged = [...new Set([...relationSizes, ...legacy])]
        if (merged.length) return merged
        if (legacy.length) return legacy
        return []
      })(),
      fillings: Array.isArray(row.filling_options) && row.filling_options.length
        ? row.filling_options.map((item) => item.slug).filter(Boolean)
        : normalizeStringList(row.fillings).map(mapFilling),
      features: Array.isArray(row.features) ? normalizeFeatures(row.features) : normalizeStringList(row.features).map(mapFeature),
      gallery,
      imageUrl,
      imageAlt,
      pageCoverDesktop: itemFromLegacyMedia(row.page_cover_desktop || row.page_cover_mobile, '', `${row.name || 'Товар'} — обложка`),
      // Both responsive slots now derive from one editable raster cover. Keep the legacy relation only as a fallback.
      pageCoverMobile: itemFromLegacyMedia(row.page_cover_desktop || row.page_cover_mobile, '', `${row.name || 'Товар'} — обложка`),
      pageCoverMuted: row.page_cover_muted === true,
      pageCoverLocation: row.page_cover_location ? {
        coverTitle: String(row.page_cover_location.cover_title || '').trim(),
        locationStatus: row.page_cover_location.location_status || null,
        place: String(row.page_cover_location.place || '').trim(),
        coordinates: String(row.page_cover_location.coordinates || '').trim(),
        dateTime: String(row.page_cover_location.date_time || '').trim(),
        sunPosition: String(row.page_cover_location.sun_position || '').trim(),
      } : null,
      pageDescription: String(row.page_description || '').trim(),
      pageCharacteristicsMedia,
      pageCharacteristicsViewerEnabled: row.page_characteristics_viewer_enabled === true,
      pageMaterials,
      coverDescription: String(row.cover_description || '').replace(/\s+/g, ' ').trim(),
      layersCatalog: String(row.layers_catalog || '').trim(),
      tags: Array.isArray(row.tags) ? row.tags.map((tag) => tag.name).filter(Boolean) : [],
      isRecommended: row.is_recommended === true,
      isActive: row.is_active !== false
    };
    });

    const isOld = (item) => item.name.trimEnd().endsWith(' OLD');
    items.sort((a, b) => Number(isOld(a)) - Number(isOld(b)));

    let sections = { ...DEFAULT_CATALOG_LISTING_SECTIONS };
    try {
      const listing = await strapi.db.query('api::catalog-listing.catalog-listing').findOne({});
      if (listing) {
        const recommendedTitle = String(listing.recommended_section_title || '').trim();
        const recommendedSubtitle = String(listing.recommended_section_subtitle || '').trim();
        const allProductsTitle = String(listing.all_products_section_title || '').trim();
        sections = {
          recommendedTitle: recommendedTitle || DEFAULT_CATALOG_LISTING_SECTIONS.recommendedTitle,
          recommendedSubtitle: recommendedSubtitle || DEFAULT_CATALOG_LISTING_SECTIONS.recommendedSubtitle,
          allProductsTitle: allProductsTitle || DEFAULT_CATALOG_LISTING_SECTIONS.allProductsTitle,
        };
      }
    } catch (error) {
      strapi.log.warn(`catalog-feed: catalog-listing unavailable: ${error.message}`);
    }

    ctx.body = { items, sections, source: 'strapi-catalog-feed' };
  }
};
