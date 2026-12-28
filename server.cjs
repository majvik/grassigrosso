const express = require('express');
const cors = require('cors');
const axios = require('axios');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const nodemailer = require('nodemailer');
const { createProxyMiddleware } = require('http-proxy-middleware');
const { createAntiSpamProtector } = require('./lib/anti-spam.cjs');
const { normalizeOriginList, buildCorsOptions } = require('./lib/cors-config.cjs');
const { buildCanonicalRedirect } = require('./lib/canonical-domain.cjs');
const db = require('./lib/db.cjs');
const consentRegistry = require('./lib/consent-registry.cjs');
const { buildConfirmationEmail } = require('./lib/confirmation-email.cjs');
const { createPagesCmsApi } = require('./lib/pages-cms-api.cjs');
const { createSiteChromeApi } = require('./lib/site-chrome-api.cjs');
const { normalizeSiteMode, getSiteCapabilities, sanitizeCatalogPayload } = require('./lib/site-mode.cjs');
require('dotenv').config();

const app = express();
const isProd = process.env.NODE_ENV === 'production';
const SITE_MODE = normalizeSiteMode(process.env.SITE_MODE);
const SITE_CAPABILITIES = getSiteCapabilities(SITE_MODE);

const PORT = Number(process.env.PORT || 3000);
const STRAPI_URL = String(process.env.STRAPI_URL || '').trim().replace(/\/+$/, '');
const STRAPI_TOKEN = String(process.env.STRAPI_TOKEN || '').trim();
const MEDUSA_URL = String(process.env.MEDUSA_URL || 'http://127.0.0.1:9000').trim().replace(/\/+$/, '');
const APP_VERSION = String(process.env.APP_VERSION || process.env.GIT_SHA || 'dev').trim();
const GEMINI_API_KEY = String(process.env.GEMINI_API_KEY || '').trim();
const GEMINI_MODEL = String(process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
const GEMINI_API_BASE_URL = String(process.env.GEMINI_API_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').trim();
const GEMINI_TIMEOUT_MS = Math.max(1000, Number(process.env.GEMINI_TIMEOUT_MS || 20000));
const INTERNAL_API_PREFIXES = [
  '/api/submit',
  '/api/catalog',
  '/api/commerce',
  '/api/pages',
  '/api/download',
  '/api/unsubscribe',
  '/api/test',
  '/api/get-chat-id',
  '/api/smtp-diag'
];

/** Пути, которые проксируются на Strapi — тело не трогаем express.json (иначе upstream получает пустой POST). */
/** `/uploads` is disk-first locally (D1) — not proxied. */
const {
  createUploadsDiskFirstMiddleware,
  defaultUploadsRoot,
} = require('./lib/uploads-disk-first.cjs');

const STRAPI_PROXY_PATH_PREFIXES = [
  '/admin',
  '/upload',
  '/content-manager',
  '/content-type-builder',
  '/i18n',
  '/documentation'
];

function isStrapiProxiedPath(req) {
  const p = String(req.path || '');
  for (const prefix of STRAPI_PROXY_PATH_PREFIXES) {
    if (p === prefix || p.startsWith(`${prefix}/`)) return true;
  }
  if (!p.startsWith('/api')) return false;
  return !INTERNAL_API_PREFIXES.some((prefix) => p.startsWith(prefix));
}

const BOT_TOKEN = process.env.BOT_TOKEN || '';
const RAW_CHAT_ID = process.env.CHAT_ID || '';
const CHAT_IDS = RAW_CHAT_ID
  .split(',')
  .map((id) => id.trim())
  .filter((id) => id.length > 0);
const CHAT_ID = CHAT_IDS[0] || '';

const SMTP_HOST = process.env.SMTP_HOST || '';
const SMTP_PORT = Number(process.env.SMTP_PORT || 465);
const SMTP_SECURE = (process.env.SMTP_SECURE || 'true') === 'true';
const SMTP_USER = process.env.SMTP_USER || '';
const SMTP_PASS = process.env.SMTP_PASS || '';
const MAIL_FROM = process.env.MAIL_FROM || SMTP_USER;
const MAIL_TO = process.env.MAIL_TO || SMTP_USER;
const SMTP_TLS_REJECT_UNAUTHORIZED = (process.env.SMTP_TLS_REJECT_UNAUTHORIZED || 'true') === 'true';

const QUEUE_RETRY_INTERVAL_MS = Number(process.env.QUEUE_RETRY_INTERVAL_MS || 15000);
const QUEUE_BASE_RETRY_DELAY_MS = Number(process.env.QUEUE_BASE_RETRY_DELAY_MS || 30000);
const QUEUE_MAX_RETRY_DELAY_MS = Number(process.env.QUEUE_MAX_RETRY_DELAY_MS || 15 * 60 * 1000);
const DELIVERY_CHANNEL_TIMEOUT_MS = Number(process.env.DELIVERY_CHANNEL_TIMEOUT_MS || 15000);
const SPAM_WINDOW_MS = Number(process.env.SPAM_WINDOW_MS || 10 * 60 * 1000);
/** В dev частые тесты форм иначе ловят 429 на полчаса — в production оставляем строгие значения. */
const SPAM_MAX_SUBMITS_PER_WINDOW = Number(
  process.env.SPAM_MAX_SUBMITS_PER_WINDOW || (isProd ? 6 : 120),
);
const SPAM_MIN_SUBMIT_INTERVAL_MS = Number(
  process.env.SPAM_MIN_SUBMIT_INTERVAL_MS || (isProd ? 8000 : 500),
);
const SPAM_BLOCK_MS = Number(process.env.SPAM_BLOCK_MS || (isProd ? 30 * 60 * 1000 : 90 * 1000));
const SPAM_MAX_COMMENT_LENGTH = Number(process.env.SPAM_MAX_COMMENT_LENGTH || 2500);
const SPAM_MAX_NAME_LENGTH = Number(process.env.SPAM_MAX_NAME_LENGTH || 120);
const SPAM_MAX_PHONE_LENGTH = Number(process.env.SPAM_MAX_PHONE_LENGTH || 40);
const SPAM_MAX_EMAIL_LENGTH = Number(process.env.SPAM_MAX_EMAIL_LENGTH || 160);
const SPAM_DISABLE_IN_NON_PROD = (process.env.SPAM_DISABLE_IN_NON_PROD || 'true') === 'true';
const CORS_ALLOWED_ORIGINS = normalizeOriginList(
  [
    process.env.CORS_ALLOWED_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173',
    'https://grassigrosso.ru',
  ].join(',')
);

/** TTL кэша ответов Strapi для GET /api/catalog/* (мс). 0 — отключено. В production по умолчанию 45s — меньше нагрузка на SQLite при трафике на /catalog. */
function readCatalogStrapiCacheTtlMs() {
  const raw = process.env.CATALOG_STRAPI_CACHE_TTL_MS;
  if (raw === undefined || raw === '') return isProd ? 45000 : 0;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, n) : (isProd ? 45000 : 0);
}

/** Extended stale window (мс) — отдаём last-good при ошибке Strapi. 0 — только fresh TTL. Prod default 24h. */
function readCatalogStrapiStaleMs() {
  const raw = process.env.CATALOG_STRAPI_STALE_MS;
  if (raw === undefined || raw === '') return isProd ? 86400000 : 0;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, n) : (isProd ? 86400000 : 0);
}

const CATALOG_STRAPI_CACHE_TTL_MS = readCatalogStrapiCacheTtlMs();
const CATALOG_STRAPI_STALE_MS = readCatalogStrapiStaleMs();
const catalogStrapiResponseCache = new Map();

const pagesCmsApi = createPagesCmsApi({
  isProd,
  strapiUrl: STRAPI_URL,
  rootDir: __dirname,
});
const siteChromeApi = createSiteChromeApi({ isProd, strapiUrl: STRAPI_URL, rootDir: __dirname });
const PAGES_STRAPI_CACHE_TTL_MS = pagesCmsApi.ttlMs;
const PAGES_STRAPI_CACHE_STALE_MS = pagesCmsApi.staleMs;

const CATALOG_DISK_SNAPSHOT_FILES = {
  'catalog:products:full': 'catalog-products.snapshot.json',
  'catalog:products:listing': 'catalog-products-listing.snapshot.json',
  'catalog:filters': 'catalog-filters.snapshot.json',
  'catalog:hero-slides': 'catalog-hero.snapshot.json',
  'download-catalog:slides': 'download-catalog-slides.snapshot.json',
};

function readCatalogDiskSnapshot(filename) {
  const candidates = [
    path.join(__dirname, 'dist', filename),
    path.join(__dirname, 'public', filename),
  ];
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const raw = fs.readFileSync(filePath, 'utf8');
      return JSON.parse(raw);
    } catch (_) {
      // try next path
    }
  }
  return undefined;
}

function getCatalogStrapiCache(key, options = {}) {
  const allowStale = options.allowStale === true;
  const row = catalogStrapiResponseCache.get(key);
  if (!row) return undefined;
  const now = Date.now();
  if (now <= row.expires) return row.body;
  if (row.staleUntil && now <= row.staleUntil) {
    return allowStale ? row.body : undefined;
  }
  catalogStrapiResponseCache.delete(key);
  return undefined;
}

function setCatalogStrapiCache(key, body, options = {}) {
  const skipEmpty = options.skipEmpty === true;
  if (skipEmpty && body && Array.isArray(body.items) && body.items.length === 0) return;
  if (CATALOG_STRAPI_CACHE_TTL_MS <= 0 && CATALOG_STRAPI_STALE_MS <= 0) return;
  const now = Date.now();
  catalogStrapiResponseCache.set(key, {
    expires: CATALOG_STRAPI_CACHE_TTL_MS > 0 ? now + CATALOG_STRAPI_CACHE_TTL_MS : now,
    staleUntil: CATALOG_STRAPI_STALE_MS > 0 ? now + CATALOG_STRAPI_STALE_MS : now,
    body,
  });
}

function resolveCatalogFallbackPayload(cacheKey) {
  const staleBody = getCatalogStrapiCache(cacheKey, { allowStale: true });
  if (staleBody !== undefined) {
    return { payload: staleBody, source: 'stale-cache' };
  }
  const filename = CATALOG_DISK_SNAPSHOT_FILES[cacheKey];
  if (!filename) return undefined;
  const diskBody = readCatalogDiskSnapshot(filename);
  if (diskBody === undefined) return undefined;
  return { payload: diskBody, source: 'disk-snapshot' };
}

function sendCatalogJson(res, payload, source) {
  const body =
    payload && typeof payload === 'object'
      ? { ...payload, ...(source ? { source } : {}) }
      : payload;
  if (source) res.set('X-Catalog-Source', source);
  attachCatalogApiCacheHeaders(res);
  return res.json(body);
}

function attachCatalogApiCacheHeaders(res) {
  if (CATALOG_STRAPI_CACHE_TTL_MS <= 0) return;
  const sec = Math.max(1, Math.floor(CATALOG_STRAPI_CACHE_TTL_MS / 1000));
  const swr = Math.min(300, sec * 5);
  res.set('Cache-Control', `public, max-age=${sec}, stale-while-revalidate=${swr}`);
}

function slimCatalogGalleryItem(item) {
  if (!item || typeof item !== 'object') return null;
  const type = item.type === 'video' ? 'video' : 'image';
  const slim = {
    type,
    src: String(item.src || ''),
  };
  if (item.alt) slim.alt = String(item.alt);
  if (item.fallbackSrc && item.fallbackSrc !== item.src) slim.fallbackSrc = String(item.fallbackSrc);
  if (type === 'image' && item.responsive) {
    const cardWidths = item.responsive.widths?.['catalog-card'];
    slim.responsive = {
      revision: item.responsive.revision,
      widths: cardWidths ? { 'catalog-card': cardWidths } : {},
    };
  }
  if (type === 'video') {
    if (item.mime) slim.mime = String(item.mime);
    if (item.poster) slim.poster = String(item.poster);
    if (item.posterFallbackSrc) slim.posterFallbackSrc = String(item.posterFallbackSrc);
  }
  return slim;
}

function slimCatalogProductsForListing(items) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => {
    const {
      layersCatalog,
      coverDescription,
      imageUrl,
      imageAlt,
      collectionPageCoverDesktop,
      collectionPageCoverMobile,
      pageCoverDesktop,
      pageCoverMobile,
      pageCoverLocation,
      pageCoverMuted,
      pageDescription,
      pageCharacteristicsMedia,
      pageCharacteristicsViewerEnabled,
      pageMaterials,
      strapiDocumentId,
      isActive,
      isRecommended,
      gallery: fullGallery,
      features,
      ...rest
    } = item;
    const gallery = Array.isArray(fullGallery)
      ? fullGallery.map(slimCatalogGalleryItem).filter(Boolean)
      : [];
    return {
      ...rest,
      ...(isRecommended === true && { isRecommended: true }),
      // List cards use the selected square cover before the unchanged ordered product gallery.
      ...(pageCoverMobile?.src && { pageCoverMobile: slimCatalogGalleryItem(pageCoverMobile) }),
      ...(pageCoverDesktop?.src && { pageCoverDesktop: slimCatalogGalleryItem(pageCoverDesktop) }),
      ...(gallery.length && { gallery }),
      ...(features?.length && { features }),
    };
  });
}

function resolveCatalogProductsView(queryView) {
  return String(queryView || 'full').trim().toLowerCase() === 'listing' ? 'listing' : 'full';
}

let isQueueProcessing = false;

const corsOptions = buildCorsOptions({
  allowedOrigins: CORS_ALLOWED_ORIGINS
});
app.use(cors(corsOptions));

app.set('trust proxy', true);
const jsonBodyParser = express.json({ limit: '1mb' });
const urlencodedBodyParser = express.urlencoded({ extended: true });
app.use((req, res, next) => {
  if (isStrapiProxiedPath(req)) return next();
  return jsonBodyParser(req, res, next);
});
app.use((req, res, next) => {
  if (isStrapiProxiedPath(req)) return next();
  return urlencodedBodyParser(req, res, next);
});

// Canonical domain and clean-URL redirect (production only)
if (process.env.NODE_ENV === 'production') {
  app.use((req, res, next) => {
    if (req.path === '/health') {
      return next();
    }
    // Не редиректим Strapi/админку на другой хост — иначе POST /admin/login даёт пустой ответ и ломает JSON в SPA.
    if (isStrapiProxiedPath(req)) {
      return next();
    }
    const targetUrl = buildCanonicalRedirect({
      hostHeader: req.headers.host,
      originalUrl: req.originalUrl,
    });
    if (!targetUrl) return next();
    return res.redirect(301, targetUrl);
  });

  app.get(['/catalogue-new', '/catalogue-new.html'], (req, res) => {
    const q = req.originalUrl.indexOf('?');
    const qs = q >= 0 ? req.originalUrl.slice(q) : '';
    res.redirect(301, `/catalog${qs}`);
  });
}

function escapeTg(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeMarkdown(text) {
  if (!text) return '';
  return String(text)
    .replace(/\*/g, '\\*')
    .replace(/_/g, '\\_')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/~/g, '\\~')
    .replace(/`/g, '\\`')
    .replace(/>/g, '\\>')
    .replace(/#/g, '\\#')
    .replace(/\+/g, '\\+')
    .replace(/-/g, '\\-')
    .replace(/=/g, '\\=')
    .replace(/\|/g, '\\|')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}');
}

function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeLeadPayload(body = {}) {
  return {
    name: String(body.name || '').trim(),
    phone: String(body.phone || '').trim(),
    comment: String(body.comment || '').trim(),
    email: String(body.email || '').trim(),
    city: String(body.city || '').trim(),
    page: String(body.page || '').trim() || 'Не указана',
  };
}

function normalizeStrapiListPayload(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.data)) return payload.data;
  return [];
}

function isStrapiDevOrPrivateOrigin(u) {
  const host = u.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1';
  const isPrivate =
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host);
  const isStrapiDevPort = u.port === '1337';
  const insecureHttpToIp = u.protocol === 'http:' && /^\d+\.\d+\.\d+\.\d+$/.test(host);
  return isLoopback || isPrivate || isStrapiDevPort || insecureHttpToIp;
}

/** Публичные URL для браузера: всегда путь от корня сайта /uploads/… (прокси Node → Strapi). */
function normalizeStrapiMediaUrl(rawUrl) {
  if (!rawUrl) return '';
  let trimmed = String(rawUrl).trim();
  if (!trimmed) return '';

  if (trimmed.startsWith('//')) {
    trimmed = `http:${trimmed}`;
  }

  const ensureRootPath = (p) => {
    const s = String(p || '');
    if (!s) return '';
    return s.startsWith('/') ? s : `/${s.replace(/^\/+/, '')}`;
  };

  // Strapi часто отдаёт «uploads/…» без ведущего / — на вложенных путях это даёт 404 (относительно URL страницы).
  if (/^uploads\//i.test(trimmed)) {
    return ensureRootPath(trimmed);
  }

  const baseTrim = (STRAPI_URL || '').replace(/\/+$/, '');

  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = new URL(trimmed);
      if (isStrapiDevOrPrivateOrigin(u)) {
        return ensureRootPath(`${u.pathname}${u.search}${u.hash}`);
      }
      return trimmed;
    }
    if (trimmed.startsWith('/')) {
      return trimmed;
    }
    if (!baseTrim) {
      return ensureRootPath(trimmed);
    }
    const baseUrl = new URL(baseTrim);
    if (isStrapiDevOrPrivateOrigin(baseUrl)) {
      return ensureRootPath(trimmed);
    }
    return `${baseTrim}/${trimmed.replace(/^\/+/, '')}`;
  } catch {
    if (trimmed.startsWith('/')) return trimmed;
    if (!baseTrim) return ensureRootPath(trimmed);
    try {
      if (isStrapiDevOrPrivateOrigin(new URL(baseTrim))) {
        return ensureRootPath(trimmed);
      }
    } catch {
      // ignore
    }
    return `${baseTrim}/${trimmed.replace(/^\/+/, '')}`;
  }
}

function mapStrapiProduct(item) {
  const node = item && item.attributes ? item.attributes : item;
  if (!node) return null;
  const normalizeStringList = (value) => {
    if (Array.isArray(value)) return value.map((entry) => String(entry || '').trim()).filter(Boolean)
    const single = String(value || '').trim()
    return single ? [single] : []
  };
  const normalizeFeatureRelations = (value) => {
    const rows = Array.isArray(value?.data) ? value.data : (Array.isArray(value) ? value : []);
    return rows
      .map((row) => {
        const attrs = row?.attributes || row || {};
        const slug = String(attrs.slug || '').trim();
        if (slug) return slug;
        const name = String(attrs.name || '').trim();
        const mapByName = {
          'Съемный чехол': 'removableCover',
          'Эффект зима-лето': 'winterSummer',
          'Разная жесткость сторон': 'dualFirmness',
        };
        return mapByName[name] || '';
      })
      .filter(Boolean);
  };
  const normalizeDimensionValue = (value) => {
    const raw = String(value || '').trim()
    const match = raw.match(/\d+/)
    return match ? match[0] : raw
  };
  const mapFirmness = (value) => {
    const raw = String(value || '').trim().toLowerCase()
    if (raw === 'мягкий') return 'soft'
    if (raw === 'средний') return 'medium'
    if (raw === 'жесткий') return 'hard'
    return raw
  };
  const mapMattressType = (value) => {
    const raw = String(value || '').trim().toLowerCase()
    if (raw === 'пружинный') return 'spring'
    if (raw === 'беспружинный') return 'nospring'
    if (raw === 'топер') return 'topper'
    return raw
  };
  const mapLoadRange = (value) => {
    const raw = String(value || '').trim()
    const dict = {
      'до_90_кг': 'upTo120',
      'до_110_кг': 'upTo120',
      'до_120_кг': 'upTo120',
      'до_130_кг': 'upTo160',
      'до_150_кг': 'upTo160',
      'до_160_кг': 'upTo160',
      'до_180_кг': 'upTo180',
      'свыше_150_кг': 'over160',
      'свыше_160_кг': 'over160',
      'свыше_180_кг': 'over160',
    }
    return dict[raw] || raw
  };
  const mapHeightRange = (value) => {
    const raw = String(value || '').trim()
    const dict = { 'низкий': 'low', 'средний': 'mid', 'высокий': 'high' }
    return dict[raw] || raw
  };
  const mapFilling = (value) => {
    const raw = String(value || '').trim()
    const dict = { 'кокос': 'coir', 'латекс': 'latex', 'мемори': 'memory', 'ппу': 'ppu', 'холкон': 'holkon' }
    return dict[raw] || raw
  };
  const mapFeature = (value) => {
    const raw = String(value || '').trim()
    const dict = {
      'съемный_чехол': 'removableCover',
      'зима_лето': 'winterSummer',
      'разная_жесткость': 'dualFirmness',
    }
    return dict[raw] || raw
  };

  const collectionRaw = node.collection?.data?.attributes || node.collection || {};
  const tagsRaw = Array.isArray(node.tags?.data) ? node.tags.data : (Array.isArray(node.tags) ? node.tags : []);
  const mediaNode = Array.isArray(node.media?.data) ? node.media.data[0] : (node.media?.data || node.media || null);
  const mediaAttrs = mediaNode?.attributes || mediaNode || {};

  const collectionName = collectionRaw.name || '';
  const collectionSlug = collectionRaw.slug || '';
  const firmness = mapFirmness(node.firmness || '');
  const mattressType = mapMattressType(node.mattress_type || node.mattressType || '');

  return {
    name: node.name || '',
    slug: node.slug || '',
    collectionName,
    collectionSlug,
    pageDescription: String(node.page_description ?? node.pageDescription ?? '').trim(),
    firmness,
    mattressType,
    heightCm: Number(node.height_cm ?? node.heightCm ?? 0),
    maxLoadKg: Number(node.max_load_kg ?? node.maxLoadKg ?? 0),
    loadRange: mapLoadRange(node.load_range ?? node.loadRange ?? ''),
    heightRange: mapHeightRange(node.height_range ?? node.heightRange ?? ''),
    widths: normalizeStringList(node.widths).map(normalizeDimensionValue),
    lengths: normalizeStringList(node.lengths).map(normalizeDimensionValue),
    fillings: normalizeStringList(node.fillings).map(mapFilling),
    features: (() => {
      const fromRelation = normalizeFeatureRelations(node.features);
      if (fromRelation.length > 0) return fromRelation;
      return normalizeStringList(node.features).map(mapFeature);
    })(),
    imageUrl: normalizeStrapiMediaUrl(mediaAttrs.url || ''),
    imageAlt: mediaAttrs.alternativeText || mediaAttrs.name || (node.name ? `Коллекция ${node.name}` : 'Изображение товара'),
    tags: tagsRaw.map((tagNode) => {
      const t = tagNode?.attributes || tagNode || {};
      return String(t.name || '').trim();
    }).filter(Boolean),
    isActive: node.is_active !== false
  };
}

function buildTelegramMessage(lead) {
  return `<b>Новая заявка с сайта</b>\n\n` +
    `• <b>Страница:</b> ${escapeTg(lead.page) || 'Не указана'}\n` +
    `• <b>Имя:</b> ${escapeTg(lead.name) || 'Не указано'}\n` +
    (lead.city ? `• <b>Город:</b> ${escapeTg(lead.city)}\n` : '') +
    (lead.email ? `• <b>Email:</b> ${escapeTg(lead.email)}\n` : '') +
    `• <b>Телефон:</b> ${escapeTg(lead.phone) || 'Не указан'}\n` +
    `• <b>Сообщение:</b> ${escapeTg(lead.comment) || 'Нет'}`;
}

function buildEmailSubject(lead) {
  return `[Grassigrosso] Новая заявка (${lead.page || 'Сайт'})`;
}

function formatMoscowTime() {
  try {
    return new Date().toLocaleString('ru-RU', {
      timeZone: 'Europe/Moscow',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    }) + ' МСК';
  } catch {
    return new Date().toISOString();
  }
}

function buildEmailText(lead) {
  return [
    'Новая заявка с сайта Grassigrosso',
    '',
    `Страница: ${lead.page || 'Не указана'}`,
    `Имя: ${lead.name || 'Не указано'}`,
    `Город: ${lead.city || 'Не указан'}`,
    `Email: ${lead.email || 'Не указан'}`,
    `Телефон: ${lead.phone || 'Не указан'}`,
    `Сообщение: ${lead.comment || 'Нет'}`,
    '',
    `Время: ${formatMoscowTime()}`
  ].join('\n');
}

function buildEmailHtml(lead) {
  return `
    <div style="font-family: Arial, sans-serif; color: #1e1e1e; line-height: 1.45;">
      <h2 style="margin: 0 0 16px;">Новая заявка с сайта Grassigrosso</h2>
      <table style="border-collapse: collapse; width: 100%; max-width: 760px;">
        <tr><td style="padding: 6px 0; font-weight: bold;">Страница:</td><td style="padding: 6px 0;">${escapeHtml(lead.page || 'Не указана')}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">Имя:</td><td style="padding: 6px 0;">${escapeHtml(lead.name || 'Не указано')}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">Город:</td><td style="padding: 6px 0;">${escapeHtml(lead.city || 'Не указан')}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">Email:</td><td style="padding: 6px 0;">${escapeHtml(lead.email || 'Не указан')}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">Телефон:</td><td style="padding: 6px 0;">${escapeHtml(lead.phone || 'Не указан')}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold; vertical-align: top;">Сообщение:</td><td style="padding: 6px 0;">${escapeHtml(lead.comment || 'Нет')}</td></tr>
      </table>
      <p style="margin-top: 16px; color: #666;">Время: ${escapeHtml(formatMoscowTime())}</p>
    </div>
  `;
}

function channelEmailConfigured() {
  return Boolean(SMTP_HOST && SMTP_USER && SMTP_PASS && MAIL_TO && MAIL_FROM);
}

function channelTelegramConfigured() {
  return Boolean(BOT_TOKEN && CHAT_IDS.length > 0);
}

function extractErrorDetails(error) {
  if (!error) return 'Unknown error';
  if (error.response?.data?.description) return String(error.response.data.description);
  if (error.response?.data?.error) return String(error.response.data.error);
  if (error.message) return String(error.message);
  return String(error);
}

function extractAxiosErrorDetails(error) {
  if (!error) return { message: 'Unknown error' };
  const details = {
    message: String(error.message || 'Request failed'),
  };
  if (error.code) details.code = String(error.code);
  if (error.config?.url) details.url = String(error.config.url);
  if (Number.isFinite(error.response?.status)) details.status = Number(error.response.status);
  if (error.response?.statusText) details.statusText = String(error.response.statusText);
  if (error.response?.data !== undefined) {
    if (typeof error.response.data === 'string') {
      details.responseData = error.response.data.slice(0, 1200);
    } else {
      details.responseData = error.response.data;
    }
  }
  return details;
}

const STATIC_MEDIA_EXT_RE = /\.(avif|webp|png|jpe?g|gif|svg|mp4|webm|woff2?|ttf|otf|ico)$/i;
const STATIC_HASHED_ASSETS_RE = /^\/assets\//;
const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable';
const CACHE_LONG_MEDIA = 'public, max-age=2592000'; // 30 дней — статика из /public/* и /uploads/*
const CACHE_HTML_REVALIDATE = 'no-cache, must-revalidate';

function applyMediaResponseHeaders(res, urlPath) {
  if (!urlPath) return;
  if (/\.avif$/i.test(urlPath)) {
    res.setHeader('Content-Type', 'image/avif');
  }
  if (/\.docx$/i.test(urlPath)) {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  }
  if (STATIC_HASHED_ASSETS_RE.test(urlPath)) {
    res.setHeader('Cache-Control', CACHE_IMMUTABLE);
  } else if (STATIC_MEDIA_EXT_RE.test(urlPath)) {
    res.setHeader('Cache-Control', CACHE_LONG_MEDIA);
  } else if (/\.html?$/i.test(urlPath)) {
    res.setHeader('Cache-Control', CACHE_HTML_REVALIDATE);
  }
}

function isStrapiAdminShellPath(urlPath) {
  if (!urlPath || !urlPath.startsWith('/admin')) return false;
  const pathOnly = urlPath.split('?')[0];
  if (/\.(js|mjs|css|map|woff2?|ttf|otf|ico|svg|png|jpe?g|gif|webp|avif)(\?|$)/i.test(pathOnly)) {
    return false;
  }
  return true;
}

function isStrapiAdminHashedAssetPath(urlPath) {
  return /^\/admin\/[^/?#]+\.(js|mjs|css)(\?|$)/i.test(String(urlPath || ''));
}

function createStrapiProxy() {
  return createProxyMiddleware({
    target: STRAPI_URL,
    changeOrigin: true,
    xfwd: true,
    ws: true,
    logLevel: 'warn',
    proxyTimeout: 60000,
    timeout: 60000,
    // Express strips the mount prefix from req.url for app.use('/admin', ...).
    // Forward the original URL so Strapi receives /admin/* instead of /init, /login, etc.
    pathRewrite: (path, req) => req.originalUrl || path,
    // http-proxy-middleware v3: events живут в `on: { ... }`, top-level onProxyRes/onError игнорируются.
    on: {
      proxyRes(proxyRes, req) {
        const originalUrl = String(req.originalUrl || '');
        const pathOnly = originalUrl.split('?')[0];

        if (originalUrl.startsWith('/uploads/')) {
          if (/\.avif(\?|$)/i.test(originalUrl)) {
            proxyRes.headers['content-type'] = 'image/avif';
          }
          proxyRes.headers['cache-control'] = CACHE_LONG_MEDIA;
        }

        // После деплоя хеши чанков меняются; shell админки не кешируем (иначе браузер тянет старые *.js).
        if (isStrapiAdminShellPath(pathOnly)) {
          proxyRes.headers['cache-control'] = CACHE_HTML_REVALIDATE;
          proxyRes.headers.pragma = 'no-cache';
        }

        // Strapi SPA отдаёт index.html на несуществующий chunk → dynamic import падает с MIME text/html.
        if (isStrapiAdminHashedAssetPath(pathOnly)) {
          const contentType = String(proxyRes.headers['content-type'] || '').toLowerCase();
          if (contentType.includes('text/html')) {
            proxyRes.statusCode = 404;
            proxyRes.headers['content-type'] = 'text/plain; charset=utf-8';
            proxyRes.headers['cache-control'] = 'no-store';
          }
        }
      },
      error(err, req, res) {
        const errorDetails = {
          message: String(err?.message || 'Proxy error'),
          code: err?.code ? String(err.code) : undefined
        };
        console.error('❌ Ошибка Strapi proxy:', { path: req.originalUrl, ...errorDetails });
        if (!res || res.headersSent) return;
        res.status(502).json({
          error: 'Failed to proxy request to Strapi',
          path: req.originalUrl,
          details: errorDetails
        });
      }
    }
  });
}

function getClientIp(req) {
  const forwardedFor = req.headers['x-forwarded-for'];
  if (typeof forwardedFor === 'string' && forwardedFor.length > 0) {
    const firstIp = forwardedFor.split(',')[0].trim();
    if (firstIp) return firstIp;
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

const antiSpamProtector = createAntiSpamProtector({
  windowMs: SPAM_WINDOW_MS,
  maxSubmitsPerWindow: SPAM_MAX_SUBMITS_PER_WINDOW,
  minSubmitIntervalMs: SPAM_MIN_SUBMIT_INTERVAL_MS,
  blockMs: SPAM_BLOCK_MS,
  maxCommentLength: SPAM_MAX_COMMENT_LENGTH,
  maxNameLength: SPAM_MAX_NAME_LENGTH,
  maxPhoneLength: SPAM_MAX_PHONE_LENGTH,
  maxEmailLength: SPAM_MAX_EMAIL_LENGTH
});

function shouldBypassAntiSpam(req) {
  if (isProd) return false;
  if (!SPAM_DISABLE_IN_NON_PROD) return false;
  const host = String(req.headers.host || '').toLowerCase();
  return host.includes('localhost') || host.includes('127.0.0.1') || host.includes('0.0.0.0');
}

function createMailTransport() {
  const transportOptions = {
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_SECURE,
    connectionTimeout: DELIVERY_CHANNEL_TIMEOUT_MS,
    greetingTimeout: DELIVERY_CHANNEL_TIMEOUT_MS,
    socketTimeout: DELIVERY_CHANNEL_TIMEOUT_MS,
    auth: {
      user: SMTP_USER,
      pass: SMTP_PASS,
    },
    tls: {
      rejectUnauthorized: SMTP_TLS_REJECT_UNAUTHORIZED,
    },
    connectionTimeout: 30000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  };

  if (!SMTP_SECURE && SMTP_PORT === 587) {
    transportOptions.secure = false;
    transportOptions.requireTLS = true;
  }

  return nodemailer.createTransport(transportOptions);
}

const PAGE_EMAIL_ROUTING = {
  'Главная страница':   ['sales@grassigrosso.com'],
  'Главная (КП)':       ['sales@grassigrosso.com'],
  'Страница "Отелям"':  ['hotels@grassigrosso.com'],
  'Отелям (каталог)':   ['hotels@grassigrosso.com'],
  'Страница "Дилерам"': ['b2b@grassigrosso.com'],
  'Страница "Каталог"': ['sales@grassigrosso.com'],
  'Скачать каталог':      ['sales@grassigrosso.com'],
  'Документы':          ['sales@grassigrosso.com'],
  'Документы (помощь)': ['sales@grassigrosso.com'],
  'Страница "Контакты"':['sales@grassigrosso.com'],
};

function getEmailRecipients(page) {
  return PAGE_EMAIL_ROUTING[page] || [MAIL_TO];
}

const DOWNLOAD_FILE_ROUTING = {
  declaration: 'Декларация.pdf',
  certificate: 'СертификатСоответствия.pdf',
  trademark: 'СвидетельствоНаТоварныйЗнак.pdf',
  presentation: 'Grassigrosso-company.pdf',
  catalog: 'Catalog_v1.2.pdf'
};

function resolveDownloadPath(filename) {
  const candidates = [
    path.join(__dirname, 'data', 'documents', filename),
    path.join(__dirname, 'dist', 'documents', filename),
    path.join(__dirname, 'public', 'documents', filename)
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

async function sendLeadToEmail(lead) {
  if (!channelEmailConfigured()) {
    throw new Error('Email channel is not configured');
  }

  const transporter = createMailTransport();
  const baseRecipients = getEmailRecipients(lead.page);
  const recipients = Array.from(new Set([...baseRecipients, 'callback@grassigrosso.com']));

  const to = recipients.join(', ');
  await transporter.sendMail({
    from: MAIL_FROM,
    to,
    subject: buildEmailSubject(lead),
    text: buildEmailText(lead),
    html: buildEmailHtml(lead),
  });
  console.log(`📧 Lead-письмо отправлено: ${to} (страница: ${lead.page})`);
}

async function sendConfirmationToUser(lead) {
  if (!channelEmailConfigured() || !lead.email) return;
  try {
    const transporter = createMailTransport();
    const { subject, html, text, attachments } = buildConfirmationEmail(lead);
    await transporter.sendMail({
      from: MAIL_FROM,
      to: lead.email,
      subject,
      html,
      text,
      attachments,
    });
    console.log(`✅ Подтверждение отправлено на ${lead.email}`);
  } catch (err) {
    console.error(`⚠️ Не удалось отправить подтверждение на ${lead.email}:`, err.message);
  }
}

async function sendLeadToTelegram(lead) {
  if (!channelTelegramConfigured()) {
    throw new Error('Telegram channel is not configured');
  }

  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  const message = buildTelegramMessage(lead);
  const errors = [];

  for (const id of CHAT_IDS) {
    try {
      await axios.post(url, {
        chat_id: id,
        text: message,
        parse_mode: 'HTML'
      }, {
        timeout: DELIVERY_CHANNEL_TIMEOUT_MS
      });
    } catch (err) {
      const detail = extractErrorDetails(err);
      errors.push({ chatId: id, error: detail });
      console.error(`❌ Telegram chat_id ${id}: ${detail}`);
    }
  }

  if (errors.length === CHAT_IDS.length) {
    const summary = errors.map((e) => `${e.chatId}: ${e.error}`).join('; ');
    throw new Error(`Telegram delivery failed for all CHAT_IDs: ${summary}`);
  }
}

async function deliverLeadWithFallback(lead) {
  const errors = {};

  // Telegram – primary (быстрый, надёжный)
  try {
    await sendLeadToTelegram(lead);
  } catch (error) {
    errors.telegram = extractErrorDetails(error);
    console.error('❌ Ошибка отправки Telegram:', errors.telegram);
  }

  // Email – secondary (дублирование)
  try {
    await sendLeadToEmail(lead);
  } catch (error) {
    errors.email = extractErrorDetails(error);
    console.error('❌ Ошибка отправки Email:', errors.email);
  }

  // Успех, если хотя бы один канал сработал
  if (!errors.telegram) {
    return { ok: true, channel: errors.email ? 'telegram' : 'telegram+email', errors };
  }
  if (!errors.email) {
    return { ok: true, channel: 'email', errors };
  }

  return { ok: false, errors };
}

function calculateRetryDelayMs(attemptNumber) {
  const exponent = Math.max(0, attemptNumber - 1);
  return Math.min(QUEUE_BASE_RETRY_DELAY_MS * (2 ** exponent), QUEUE_MAX_RETRY_DELAY_MS);
}

async function migrateJsonQueueToSqlite() {
  const legacyPath = process.env.QUEUE_FILE_PATH || path.join(__dirname, 'data', 'delivery-queue.json');
  try {
    const raw = await fsp.readFile(legacyPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      await fsp.rename(legacyPath, legacyPath + '.bak').catch(() => {});
      return 0;
    }
    const count = db.importFromQueue(parsed);
    await fsp.rename(legacyPath, legacyPath + '.bak');
    console.log(`📦 Мигрировано ${count} заявок из JSON в SQLite`);
    return count;
  } catch (err) {
    if (err.code === 'ENOENT') return 0;
    console.error('⚠️ Ошибка миграции JSON-очереди:', err.message);
    return 0;
  }
}

async function processQueue() {
  if (isQueueProcessing) return;
  isQueueProcessing = true;

  try {
    const pending = db.getPendingLeads(Date.now());

    for (const row of pending) {
      const lead = {
        name: row.name,
        phone: row.phone,
        email: row.email,
        city: row.city,
        comment: row.comment,
        page: row.page,
      };

      const attemptNumber = row.attempts + 1;
      const result = await deliverLeadWithFallback(lead);

      if (result.ok) {
        db.markDelivered(row.id, result.channel);
        console.log(`✅ Заявка #${row.id} доставлена через ${result.channel}`);
        // Подтверждение пользователю отправляется только после фактической
        // доставки заявки менеджерам. Ошибка подтверждения не возвращает
        // уже доставленную заявку обратно в очередь.
        sendConfirmationToUser(lead);
        continue;
      }

      const delayMs = calculateRetryDelayMs(attemptNumber);
      const errorText = JSON.stringify(result.errors);
      db.updateRetrySchedule(row.id, attemptNumber, Date.now() + delayMs, errorText);
      console.error(`❌ Заявка #${row.id} не доставлена (попытка ${attemptNumber}). Повтор через ${Math.round(delayMs / 1000)}s`);
    }
  } catch (error) {
    console.error('❌ Ошибка обработки очереди:', extractErrorDetails(error));
  } finally {
    isQueueProcessing = false;
  }
}

async function initializeDeliveryChannels() {
  if (channelTelegramConfigured()) {
    console.log('📲 Telegram канал настроен (primary)');
  } else {
    console.warn('⚠️ Telegram не настроен (проверьте BOT_TOKEN/CHAT_ID)');
  }

  if (channelEmailConfigured()) {
    console.log('📧 SMTP канал настроен (secondary)');
  } else {
    console.warn('⚠️ SMTP не настроен (проверьте SMTP_HOST/SMTP_USER/SMTP_PASS/MAIL_TO)');
  }

  db.getDb();
  await migrateJsonQueueToSqlite();

  const pendingCount = db.getPendingCount();
  console.log(`📥 SQLite инициализирована: ${pendingCount} заявок ожидают доставки (${db.DB_PATH})`);

  const timer = setInterval(() => {
    processQueue().catch((error) => {
      console.error('❌ Queue tick error:', extractErrorDetails(error));
    });
  }, QUEUE_RETRY_INTERVAL_MS);
  timer.unref();
}

console.log('\n🚀 Starting server...');
console.log(`   PORT: ${PORT}`);
console.log(`   APP_VERSION: ${APP_VERSION}`);
console.log(`   SITE_MODE: ${SITE_MODE}`);
console.log(`   BOT_TOKEN: ${BOT_TOKEN ? '✅ Set' : '❌ Not set'}`);
console.log(`   CHAT_ID: ${CHAT_IDS.length > 0 ? '✅ Set' : '❌ Not set'}`);
console.log(`   SMTP_HOST: ${SMTP_HOST ? '✅ Set' : '❌ Not set'}`);
console.log(`   SMTP_USER: ${SMTP_USER ? '✅ Set' : '❌ Not set'}`);
console.log(`   MAIL_TO: ${MAIL_TO ? '✅ Set' : '❌ Not set'}`);
console.log(`   SPAM_WINDOW_MS: ${SPAM_WINDOW_MS}`);
console.log(`   SPAM_MAX_SUBMITS_PER_WINDOW: ${SPAM_MAX_SUBMITS_PER_WINDOW}`);
console.log(`   SPAM_MIN_SUBMIT_INTERVAL_MS: ${SPAM_MIN_SUBMIT_INTERVAL_MS}`);
console.log(`   SPAM_BLOCK_MS: ${SPAM_BLOCK_MS}`);
console.log(`   CORS_ALLOWED_ORIGINS: ${CORS_ALLOWED_ORIGINS.length > 0 ? CORS_ALLOWED_ORIGINS.join(', ') : '(none)'}`);
console.log(`   DB_PATH: ${db.DB_PATH}`);
console.log(`   CATALOG_STRAPI_CACHE_TTL_MS: ${CATALOG_STRAPI_CACHE_TTL_MS}`);
console.log(`   PAGES_STRAPI_CACHE_TTL_MS: ${PAGES_STRAPI_CACHE_TTL_MS}`);
console.log(`   PAGES_STRAPI_CACHE_STALE_MS: ${PAGES_STRAPI_CACHE_STALE_MS}\n`);

app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    version: APP_VERSION,
    siteMode: SITE_MODE,
    queueSize: db.getPendingCount(),
    channels: {
      email: channelEmailConfigured(),
      telegram: channelTelegramConfigured()
    }
  });
});

if (SITE_CAPABILITIES.commerce) {
  const { createCommerceClients } = require('./server/commerce/commerce-client.cjs');
  const { createCommerceCatalogRouter } = require('./server/commerce/routes/catalog-routes.cjs');
  const commerceClients = createCommerceClients({
    strapi: { baseUrl: STRAPI_URL || 'http://127.0.0.1:1337', token: STRAPI_TOKEN, timeoutMs: 2500 },
    medusa: { baseUrl: MEDUSA_URL, timeoutMs: 2500 },
  });
  app.use('/api/commerce', createCommerceCatalogRouter(commerceClients));
}

if (SITE_CAPABILITIES.smartSelector) {
  const { createCatalogSmartSelect } = require('./lib/catalog-smart-select.cjs');
  const catalogSmartSelect = createCatalogSmartSelect({ axios, apiKey: GEMINI_API_KEY, model: GEMINI_MODEL, baseUrl: GEMINI_API_BASE_URL, timeoutMs: GEMINI_TIMEOUT_MS });
  const catalogSmartSelectRateLimit = new Map();

  app.post('/api/catalog/smart-select', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const now = Date.now();
    const ip = getClientIp(req);
    const current = catalogSmartSelectRateLimit.get(ip);
    const windowMs = 60 * 1000;
    const maxRequests = isProd ? 5 : 60;
    const bucket = !current || now - current.startedAt >= windowMs ? { startedAt: now, count: 0 } : current;
    bucket.count += 1;
    catalogSmartSelectRateLimit.set(ip, bucket);
    if (bucket.count > maxRequests) return res.status(429).json({ error: 'Слишком много запросов. Попробуйте через минуту.' });

    try {
      const result = await catalogSmartSelect.select(req.body?.text);
      return res.status(200).json(result);
    } catch (error) {
      if (error.code === 'INVALID_INPUT') return res.status(400).json({ error: 'Опишите, какой матрас вам нужен.' });
      if (error.code === 'INPUT_TOO_LONG') return res.status(413).json({ error: 'Текст слишком длинный.' });
      if (error.code === 'NOT_CONFIGURED') return res.status(503).json({ error: 'Умный подбор пока не настроен.' });
      if (error.code === 'RATE_LIMIT') {
        if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
        return res.status(429).json({ error: 'Сервис подбора занят. Попробуйте чуть позже.' });
      }
      if (error.code === 'TIMEOUT') return res.status(504).json({ error: 'Сервис подбора отвечает слишком долго.' });
      return res.status(502).json({ error: 'Не удалось разобрать пожелания. Попробуйте ещё раз.' });
    }
  });
}

app.get('/api/catalog/hero-slides', async (req, res) => {
  if (!STRAPI_URL) {
    return res.status(503).json({ error: 'STRAPI_URL is not configured', slides: [] });
  }

  const cacheKey = 'catalog:hero-slides';
  const cached = getCatalogStrapiCache(cacheKey);
  if (cached !== undefined) {
    attachCatalogApiCacheHeaders(res);
    return res.json(cached);
  }

  try {
    const feedUrl = `${STRAPI_URL}/api/catalog-hero-feed`;
    const response = await axios.get(feedUrl, { timeout: 10000 });
    const slides = Array.isArray(response.data?.slides) ? response.data.slides : [];
    const normalizedSlides = slides.map((slide) => ({
      type: slide.type === 'video' ? 'video' : 'image',
      src: normalizeStrapiMediaUrl(slide.src || ''),
      ...(slide.responsive && { responsive: slide.responsive }),
      poster: normalizeStrapiMediaUrl(slide.poster || ''),
      alt: String(slide.alt || '').trim(),
      mime: String(slide.mime || '').trim(),
    })).filter((slide) => slide.src);
    const autoplayRaw = Number(response.data?.autoplayMs ?? response.data?.autoplay_ms);
    const autoplayMs = Number.isFinite(autoplayRaw) ? Math.max(2500, autoplayRaw) : 6500;
    const payload = {
      slides: normalizedSlides,
      autoplayMs,
      source: response.data?.source || 'strapi-catalog-hero-feed',
    };
    setCatalogStrapiCache(cacheKey, payload);
    attachCatalogApiCacheHeaders(res);
    return res.json(payload);
  } catch (error) {
    const details = extractAxiosErrorDetails(error);
    console.error('❌ Ошибка загрузки hero-слайдера из Strapi:', details);
    const fallback = resolveCatalogFallbackPayload(cacheKey);
    if (fallback) {
      return sendCatalogJson(res, fallback.payload, fallback.source);
    }
    return res.status(502).json({
      error: 'Failed to fetch catalog hero from Strapi',
      details,
      slides: [],
    });
  }
});

app.get('/api/download-catalog/slides', async (req, res) => {
  if (!STRAPI_URL) {
    return res.status(503).json({ error: 'STRAPI_URL is not configured', slides: [] });
  }

  const cacheKey = 'download-catalog:slides';
  const cached = getCatalogStrapiCache(cacheKey);
  if (cached !== undefined) {
    attachCatalogApiCacheHeaders(res);
    return res.json(cached);
  }

  try {
    const feedUrl = `${STRAPI_URL}/api/download-catalog-feed`;
    const response = await axios.get(feedUrl, { timeout: 10000 });
    const slides = Array.isArray(response.data?.slides) ? response.data.slides : [];
    const normalizedSlides = slides.map((slide) => ({
      type: slide.type === 'video' ? 'video' : 'image',
      src: normalizeStrapiMediaUrl(slide.src || ''),
      ...(slide.responsive && { responsive: slide.responsive }),
      poster: normalizeStrapiMediaUrl(slide.poster || ''),
      alt: String(slide.alt || '').trim(),
      mime: String(slide.mime || '').trim(),
    })).filter((slide) => slide.src);
    const autoplayRaw = Number(response.data?.autoplayMs ?? response.data?.autoplay_ms);
    const autoplayMs = Number.isFinite(autoplayRaw) ? Math.max(2500, autoplayRaw) : 6500;
    const displayMode = response.data?.displayMode === 'image_only' ? 'image_only' : 'slider';
    const visibleSlides = displayMode === 'image_only' ? normalizedSlides.slice(0, 1) : normalizedSlides;
    const payload = {
      slides: visibleSlides,
      autoplayMs,
      displayMode,
      source: response.data?.source || 'strapi-download-catalog-feed',
    };
    setCatalogStrapiCache(cacheKey, payload);
    attachCatalogApiCacheHeaders(res);
    return res.json(payload);
  } catch (error) {
    const details = extractAxiosErrorDetails(error);
    console.error('❌ Ошибка загрузки слайдера /download-catalog из Strapi:', details);
    const fallback = resolveCatalogFallbackPayload(cacheKey);
    if (fallback) {
      return sendCatalogJson(res, fallback.payload, fallback.source);
    }
    return res.status(502).json({
      error: 'Failed to fetch download-catalog slides from Strapi',
      details,
      slides: [],
    });
  }
});

app.get('/api/catalog/products', async (req, res) => {
  if (!STRAPI_URL) {
    return res.status(503).json({ error: 'STRAPI_URL is not configured' });
  }

  const view = resolveCatalogProductsView(req.query.view);
  const cacheKeyFull = 'catalog:products:full';
  const cacheKeyListing = 'catalog:products:listing';

  const respondWithView = (fullPayload, options = {}) => {
    fullPayload = sanitizeCatalogPayload(fullPayload, SITE_MODE);
    const shouldCache = options.cache !== false;
    const responseSource = options.source || fullPayload.source;
    if (view === 'listing') {
      const listingPayload = {
        ...fullPayload,
        items: slimCatalogProductsForListing(fullPayload.items),
        view: 'listing',
      };
      if (shouldCache) {
        setCatalogStrapiCache(cacheKeyListing, listingPayload, { skipEmpty: true });
      }
      return sendCatalogJson(res, listingPayload, responseSource);
    }
    return sendCatalogJson(res, { ...fullPayload, view: 'full' }, responseSource);
  };

  const cachedFull = getCatalogStrapiCache(cacheKeyFull);
  if (cachedFull !== undefined) {
    if (view === 'listing') {
      const cachedListing = getCatalogStrapiCache(cacheKeyListing);
      if (cachedListing !== undefined) {
        attachCatalogApiCacheHeaders(res);
        return res.json(cachedListing);
      }
    } else {
      attachCatalogApiCacheHeaders(res);
      return res.json({ ...cachedFull, view: 'full' });
    }
    return respondWithView(cachedFull);
  }

  if (view === 'listing') {
    const cachedListing = getCatalogStrapiCache(cacheKeyListing);
    if (cachedListing !== undefined) {
      attachCatalogApiCacheHeaders(res);
      return res.json(cachedListing);
    }
  }

  try {
    // Preferred: custom public Strapi endpoint (no role permissions needed)
    const feedUrl = `${STRAPI_URL}/api/catalog-feed`;
    const feedResponse = await axios.get(feedUrl, { timeout: 15000 });
    const feedItems = Array.isArray(feedResponse.data?.items) ? feedResponse.data.items : [];
    const normalizedFeedItems = feedItems.map((item) => ({
      ...item,
      imageUrl: normalizeStrapiMediaUrl(item?.imageUrl || '')
    }));
    // Treat a successful feed response as authoritative even when list is empty.
    // This avoids false 502 when Strapi /api/products is unavailable in current setup.
    const sections =
      feedResponse.data?.sections && typeof feedResponse.data.sections === 'object'
        ? feedResponse.data.sections
        : undefined;
    const payload = sanitizeCatalogPayload({
      items: normalizedFeedItems,
      ...(sections ? { sections } : {}),
      source: 'strapi-catalog-feed',
    }, SITE_MODE);
    if (normalizedFeedItems.length > 0) {
      setCatalogStrapiCache(cacheKeyFull, payload, { skipEmpty: true });
    }
    return respondWithView(payload, { cache: normalizedFeedItems.length > 0 });
  } catch (_) {
    // Fallback to default products endpoint (if project is configured that way)
  }

  try {
    const fallbackUrl = `${STRAPI_URL}/api/products`;
    const fallbackResponse = await axios.get(fallbackUrl, {
      headers: STRAPI_TOKEN ? { Authorization: `Bearer ${STRAPI_TOKEN}` } : {},
      params: {
        'filters[is_active][$eq]': true,
        'populate[collection]': '*',
        'populate[tags]': '*',
        'populate[media]': '*',
        sort: ['sort_order:asc', 'id:asc'],
        pagination: { pageSize: 100 }
      },
      timeout: 15000
    });

    const rows = normalizeStrapiListPayload(fallbackResponse.data);
    const products = rows.map(mapStrapiProduct).filter((item) => item && item.name);
    const payload = sanitizeCatalogPayload({ items: products, source: 'strapi-products' }, SITE_MODE);
    if (products.length > 0) {
      setCatalogStrapiCache(cacheKeyFull, payload, { skipEmpty: true });
    }
    return respondWithView(payload, { cache: products.length > 0 });
  } catch (error) {
    const details = extractAxiosErrorDetails(error);
    console.error('❌ Ошибка загрузки каталога из Strapi:', details);
    const fallbackKey = view === 'listing' ? cacheKeyListing : cacheKeyFull;
    let fallback = resolveCatalogFallbackPayload(fallbackKey);
    if (!fallback && view === 'listing') {
      const fullFallback = resolveCatalogFallbackPayload(cacheKeyFull);
      if (fullFallback) {
        fallback = {
          payload: fullFallback.payload,
          source: fullFallback.source,
        };
      }
    }
    if (fallback) {
      return respondWithView(fallback.payload, { cache: false, source: fallback.source });
    }
    return res.status(502).json({
      error: 'Failed to fetch catalog from Strapi',
      details
    });
  }
});

app.get('/api/catalog/filters', async (req, res) => {
  if (!STRAPI_URL) {
    return res.status(503).json({ error: 'STRAPI_URL is not configured' });
  }

  const cacheKey = 'catalog:filters';
  const cached = getCatalogStrapiCache(cacheKey);
  if (cached !== undefined) {
    attachCatalogApiCacheHeaders(res);
    return res.json(cached);
  }

  try {
    const filterFeedUrl = `${STRAPI_URL}/api/catalog-filter-feed`;
    const shareHelpFeedUrl = `${STRAPI_URL}/api/catalog-share-help-feed`;
    const [filterResponse, shareHelpResponse] = await Promise.all([
      axios.get(filterFeedUrl, { timeout: 10000 }),
      axios.get(shareHelpFeedUrl, { timeout: 10000 }).catch((error) => {
        console.warn('⚠️ catalog-share-help-feed unavailable:', extractAxiosErrorDetails(error));
        return { data: { shareHelp: {} } };
      }),
    ]);
    const groups = filterResponse.data?.groups && typeof filterResponse.data.groups === 'object'
      ? filterResponse.data.groups
      : {};
    const filterHelp =
      filterResponse.data?.filterHelp && typeof filterResponse.data.filterHelp === 'object' && !Array.isArray(filterResponse.data.filterHelp)
        ? filterResponse.data.filterHelp
        : {};
    const shareHelp =
      shareHelpResponse.data?.shareHelp && typeof shareHelpResponse.data.shareHelp === 'object' && !Array.isArray(shareHelpResponse.data.shareHelp)
        ? shareHelpResponse.data.shareHelp
        : {};
    const payload = {
      groups,
      filterHelp,
      shareHelp,
      source: filterResponse.data?.source || 'strapi-catalog-filter-feed',
    };
    setCatalogStrapiCache(cacheKey, payload);
    attachCatalogApiCacheHeaders(res);
    return res.json(payload);
  } catch (error) {
    const details = extractAxiosErrorDetails(error);
    console.error('❌ Ошибка загрузки фильтров каталога из Strapi:', details);
    const fallback = resolveCatalogFallbackPayload(cacheKey);
    if (fallback) {
      return sendCatalogJson(res, fallback.payload, fallback.source);
    }
    return res.status(502).json({
      error: 'Failed to fetch catalog filters from Strapi',
      details,
    });
  }
});

app.get('/api/pages/:slug', async (req, res) => {
  const slug = String(req.params.slug || '').trim();
  try {
    const result = await pagesCmsApi.resolvePage(slug);
    if (result.headers) {
      for (const [key, value] of Object.entries(result.headers)) {
        res.set(key, value);
      }
    }
    if (result.source) {
      res.set('X-Pages-Source', result.source);
    }
    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error('❌ Ошибка /api/pages/:slug:', error);
    return res.status(503).json({
      error: 'Pages content unavailable',
      slug,
      details: String(error && error.message ? error.message : error),
    });
  }
});

app.get('/api/site-chrome', async (_req, res) => {
  try {
    const result = await siteChromeApi.resolve();
    for (const [key, value] of Object.entries(result.headers || {})) res.set(key, value);
    return res.status(result.status).json(result.body);
  } catch (error) {
    return res.status(503).json({ error: 'Site chrome unavailable', details: String(error?.message || error) });
  }
});

// Disk-first /uploads (Phase 5 D1): serve from strapi-catalog/public/uploads without Strapi.
// Miss → 404; never proxy. GET/HEAD only.
app.use(
  createUploadsDiskFirstMiddleware({
    uploadsRoot: defaultUploadsRoot(__dirname),
  }),
);

// Прокси админки / upload API Strapi (не /uploads — см. disk-first выше).
if (STRAPI_URL) {
  const strapiProxy = createStrapiProxy();
  app.use(STRAPI_PROXY_PATH_PREFIXES, strapiProxy);
  if (isProd) {
    app.use('/api', (req, res, next) => {
      const originalPath = req.originalUrl || req.url || '';
      const isInternal = INTERNAL_API_PREFIXES.some((prefix) => originalPath.startsWith(prefix));
      if (isInternal) return next();
      return strapiProxy(req, res, next);
    });
  }
}

app.get('/api/download/:docId', (req, res) => {
  const docId = String(req.params.docId || '').trim().toLowerCase();
  const filename = DOWNLOAD_FILE_ROUTING[docId];

  if (!filename) {
    return res.status(404).json({ error: 'Документ не найден' });
  }

  const filePath = resolveDownloadPath(filename);
  if (!filePath) {
    return res.status(404).json({ error: 'Файл недоступен' });
  }

  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  return res.sendFile(filePath);
});

if (!isProd) {
  app.get('/api/test', (req, res) => {
    res.json({
      message: 'API работает!',
      timestamp: new Date().toISOString()
    });
  });

  app.post('/api/test', (req, res) => {
    res.json({
      message: 'POST API работает!',
      body: req.body,
      timestamp: new Date().toISOString()
    });
  });

  app.get('/api/get-chat-id', async (req, res) => {
    try {
      if (!BOT_TOKEN) {
        return res.status(500).json({ error: 'BOT_TOKEN не настроен' });
      }

      const url = `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates`;
      const response = await axios.get(url);

      if (response.data.ok && response.data.result.length > 0) {
        const lastUpdate = response.data.result[response.data.result.length - 1];
        const chatId = lastUpdate.message?.chat?.id;

        if (chatId) {
          return res.json({
            chat_id: chatId,
            message: `Ваш CHAT_ID: ${chatId}. Добавьте его в .env файл как CHAT_ID=${chatId}`
          });
        }
      }

      return res.json({
        message: 'Не найдено сообщений. Отправьте любое сообщение боту и попробуйте снова.',
        hint: 'После отправки сообщения боту, обновите эту страницу'
      });
    } catch (error) {
      console.error('Ошибка при получении CHAT_ID:', extractErrorDetails(error));
      return res.status(500).json({ error: 'Ошибка при получении CHAT_ID' });
    }
  });

  app.get('/api/smtp-diag', async (req, res) => {
    const net = require('net');
    const dns = require('dns');
    const results = {
      timestamp: new Date().toISOString(),
      config: {
        SMTP_HOST,
        SMTP_PORT,
        SMTP_SECURE,
        SMTP_USER: SMTP_USER ? '✅ Set' : '❌ Not set',
        SMTP_PASS: SMTP_PASS ? '✅ Set' : '❌ Not set',
        MAIL_FROM,
        MAIL_TO,
      },
      tests: {}
    };

    // 1. DNS resolve
    try {
      const addresses = await new Promise((resolve, reject) => {
        dns.resolve4(SMTP_HOST, (err, addrs) => err ? reject(err) : resolve(addrs));
      });
      results.tests.dns = { ok: true, addresses };
    } catch (err) {
      results.tests.dns = { ok: false, error: err.message };
    }

    // 2. TCP connect port 465
    for (const port of [465, 587]) {
      try {
        await new Promise((resolve, reject) => {
          const sock = net.createConnection({ host: SMTP_HOST, port, timeout: 10000 });
          sock.once('connect', () => { sock.destroy(); resolve(); });
          sock.once('timeout', () => { sock.destroy(); reject(new Error(`TCP timeout ${port}`)); });
          sock.once('error', (e) => { sock.destroy(); reject(e); });
        });
        results.tests[`tcp_${port}`] = { ok: true };
      } catch (err) {
        results.tests[`tcp_${port}`] = { ok: false, error: err.message };
      }
    }

    // 3. Nodemailer verify (current config)
    try {
      const transporter = createMailTransport();
      await transporter.verify();
      results.tests.nodemailer_verify = { ok: true, message: 'SMTP auth successful' };
    } catch (err) {
      results.tests.nodemailer_verify = { ok: false, error: err.message, code: err.code };
    }

    // 4. Nodemailer verify port 587 (if current is 465)
    if (SMTP_PORT === 465) {
      try {
        const alt = nodemailer.createTransport({
          host: SMTP_HOST, port: 587, secure: false, requireTLS: true,
          auth: { user: SMTP_USER, pass: SMTP_PASS },
          tls: { rejectUnauthorized: SMTP_TLS_REJECT_UNAUTHORIZED },
          connectionTimeout: 15000, greetingTimeout: 10000, socketTimeout: 15000,
        });
        await alt.verify();
        results.tests.nodemailer_verify_587 = { ok: true, message: 'SMTP auth on 587 successful' };
      } catch (err) {
        results.tests.nodemailer_verify_587 = { ok: false, error: err.message, code: err.code };
      }
    }

    const allOk = Object.values(results.tests).every(t => t.ok);
    res.status(allOk ? 200 : 500).json(results);
  });
}

const { verifyUnsubscribeToken } = require('./lib/confirmation-email.cjs');

app.get('/api/unsubscribe', async (req, res) => {
  const { email, token } = req.query;

  if (!email || !token) {
    return res.status(400).send('Неверная ссылка отписки');
  }

  try {
    if (!verifyUnsubscribeToken(email, token)) {
      return res.status(403).send('Неверная ссылка отписки');
    }
  } catch {
    return res.status(403).send('Неверная ссылка отписки');
  }

  if (channelEmailConfigured()) {
    try {
      const transporter = createMailTransport();
      const notifyRecipients = [
        'sales@grassigrosso.com',
        'callback@grassigrosso.com',
      ].join(', ');

      await transporter.sendMail({
        from: MAIL_FROM,
        to: notifyRecipients,
        subject: `Запрос на отписку: ${email}`,
        text: `Email ${email} запрашивает исключение из рассылки.\n\nДата: ${new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}`,
        html: `<p>Email <strong>${email}</strong> запрашивает исключение из рассылки.</p><p>Дата: ${new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}</p>`,
      });
      console.log(`📧 Уведомление об отписке ${email} отправлено`);
    } catch (err) {
      console.error(`⚠️ Не удалось отправить уведомление об отписке:`, err.message);
    }
  }

  return res.redirect('/unsubscribe');
});

app.post('/api/submit', async (req, res) => {
  const lead = normalizeLeadPayload(req.body);

  if (!shouldBypassAntiSpam(req)) {
    const antiSpamResult = antiSpamProtector.checkSubmission({
      ip: getClientIp(req),
      body: req.body,
      lead
    });
    if (!antiSpamResult.ok) {
      if (antiSpamResult.retryAfterSeconds) {
        res.setHeader('Retry-After', String(antiSpamResult.retryAfterSeconds));
      }
      console.warn(`🛡️ Антиспам: блокировка submit с IP ${antiSpamResult.ip}. Причина: ${antiSpamResult.error}`);
      return res.status(antiSpamResult.status).json({
        error: antiSpamResult.error
      });
    }
  }

  const consentError = consentRegistry.consentRequestError(req.body);
  if (consentError) {
    return res.status(400).json({ error: 'Требуется согласие на обработку персональных данных' });
  }

  if (!lead.name || !lead.phone || !lead.email) {
    return res.status(400).json({
      error: 'name, phone и email обязательны'
    });
  }

  if (!channelEmailConfigured() && !channelTelegramConfigured()) {
    return res.status(500).json({
      error: 'Нет активных каналов доставки (email/telegram)'
    });
  }

  let leadId;
  try {
    leadId = db.insertLeadWithConsent(lead, consentRegistry.consentProof(
      req.body.formId,
      req.body.pagePath,
      new Date().toISOString(),
      getClientIp(req),
      req.get('user-agent') || '',
    ));
  } catch (dbErr) {
    console.error('❌ Ошибка записи в БД:', extractErrorDetails(dbErr));
    return res.status(500).json({ error: 'Ошибка обработки заявки' });
  }

  // SQLite — граница надёжного приёма. Не держим HTTP-запрос открытым, пока
  // Telegram/SMTP отвечают: это вызывало ложный client timeout и дубли заявок.
  setImmediate(() => {
    processQueue().catch((error) => {
      console.error('❌ Immediate queue processing error:', extractErrorDetails(error));
    });
  });

  return res.status(202).json({
    success: true,
    delivery: 'queued',
    queued: true,
    leadId
  });
});

// Disabled product capabilities fail closed before the development frontend proxy.
// Their implementation modules and external clients are never loaded in showcase mode.
if (!SITE_CAPABILITIES.smartSelector) {
  app.all('/api/catalog/smart-select', (_req, res) => res.status(404).json({ error: 'Not found' }));
}
if (!SITE_CAPABILITIES.commerce) {
  app.use('/api/commerce', (_req, res) => res.status(404).json({ error: 'Not found' }));
}

const isDev = !isProd;

if (isDev) {
  app.use(createProxyMiddleware({
    target: 'http://127.0.0.1:5174',
    changeOrigin: true,
    ws: true,
    logLevel: 'silent',
    filter: (pathname) => !pathname.startsWith('/api')
  }));
} else {
  const staticPath = path.join(__dirname, 'dist');

  // Явная раздача OG-изображения с кэшированием, чтобы краулеры/соцсети стабильно получали картинку
  app.get('/social-image.png', (req, res) => {
    const file = path.join(staticPath, 'social-image.png');
    if (!fs.existsSync(file)) {
      return res.status(404).end();
    }
    res.set({
      'Cache-Control': 'public, max-age=604800, immutable',
      'Content-Type': 'image/png'
    });
    res.sendFile(file);
  });

  const documentsVolumePath = path.join(__dirname, 'data', 'documents');
  if (fs.existsSync(documentsVolumePath)) {
    app.use('/documents', express.static(documentsVolumePath, {
      redirect: false,
      setHeaders(res, filePath) {
        applyMediaResponseHeaders(res, filePath);
      }
    }));
  }

  app.use(express.static(staticPath, {
    extensions: ['html', 'htm'],
    index: false,
    redirect: false,
    setHeaders(res, filePath) {
      const requestPath = (res.req && res.req.path) || filePath;
      applyMediaResponseHeaders(res, requestPath);
    }
  }));

  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) {
      return next();
    }

    const normalizedPath = (req.path === '/' || req.path === '') ? '/' : req.path;
    if (normalizedPath === '/') {
      const indexPath = path.join(staticPath, 'index.html');
      if (fs.existsSync(indexPath)) {
        return res.sendFile(indexPath);
      }
    }

    const requestedPath = path.join(staticPath, req.path);
    const htmlPath = path.join(staticPath, req.path + '.html');

    if (fs.existsSync(requestedPath) && !fs.statSync(requestedPath).isDirectory()) {
      return res.sendFile(requestedPath);
    }

    if (fs.existsSync(htmlPath)) {
      return res.sendFile(htmlPath);
    }

    const notFoundPath = path.join(staticPath, '404.html');
    if (fs.existsSync(notFoundPath)) {
      return res.status(404).sendFile(notFoundPath);
    }
    return res.status(404).sendFile(path.join(staticPath, 'index.html'));
  });
}

initializeDeliveryChannels().catch((error) => {
  console.error('❌ Инициализация каналов не завершилась:', extractErrorDetails(error));
});

const spamCleanupTimer = setInterval(() => {
  antiSpamProtector.cleanupState();
}, Math.max(60000, Math.floor(SPAM_WINDOW_MS / 2)));
spamCleanupTimer.unref();

// Local review is opt-in and must never publish a client API to the LAN.
const listenHost = !isProd && process.env.CATALOG_REVIEW_LOOPBACK === '1' ? '127.0.0.1' : '0.0.0.0';
const server = app.listen(PORT, listenHost, () => {
  console.log(`\n✅ Server running on port ${PORT}`);
  console.log('📡 API endpoints:');
  console.log('   - GET  /health');
  if (!isProd) {
    console.log('   - GET  /api/test');
    console.log('   - POST /api/test');
    console.log('   - GET  /api/get-chat-id');
    console.log('   - GET  /api/smtp-diag');
  }
  console.log('   - POST /api/submit');
  console.log(`🌐 Frontend: http://${listenHost}:${PORT}\n`);
});

server.on('error', (error) => {
  console.error('❌ Server error:', error);
  if (error.code === 'EADDRINUSE') {
    console.error(`   Port ${PORT} is already in use`);
    process.exit(1);
  }
});

process.on('uncaughtException', (error) => {
  console.error('❌ Uncaught Exception:', error);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason);
});
