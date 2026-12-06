'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const sharp = require('sharp');
const { getResponsiveRasterDimensions, resizeResponsiveRaster, writeResponsiveRaster } = require('./responsive-raster');

const FORMATS = ['avif', 'webp', 'png'];

function isSupportedRasterUpload(file) {
  const ext = String(file?.ext || path.extname(file?.url || '')).toLowerCase();
  const mime = String(file?.mime || '').toLowerCase();
  return /^image\/(png|jpe?g|webp|avif)$/.test(mime) || /^\.(png|jpe?g|webp|avif)$/.test(ext);
}

async function loadSlots() {
  const candidates = [
    path.resolve(process.cwd(), '..', 'src/media/responsive-media-slots.json'),
    path.resolve(process.cwd(), 'src/media/responsive-media-slots.json'),
    path.resolve(__dirname, '../../../../src/media/responsive-media-slots.json'),
  ];
  for (const candidate of candidates) {
    try {
      return JSON.parse(await fs.readFile(candidate, 'utf8'));
    } catch {
      // Try the next source/dist layout.
    }
  }
  throw new Error('Responsive media slot registry was not found');
}

async function generateUploadResponsiveVariants({ file, publicDir, slots }) {
  if (!isSupportedRasterUpload(file)) return { generated: [], skipped: [] };
  const pathname = decodeURIComponent(String(file.url || '').split(/[?#]/)[0]);
  if (!pathname.startsWith('/uploads/') || pathname.includes('/responsive/')) {
    return { generated: [], skipped: [] };
  }
  const source = path.join(publicDir, pathname.replace(/^\//, ''));
  const metadata = await sharp(source).metadata();
  if (!metadata.width || !metadata.height) throw new Error(`Cannot read uploaded image dimensions: ${pathname}`);
  const outputDir = path.join(path.dirname(source), 'responsive');
  const basename = path.basename(source, path.extname(source));
  const generated = [];
  const skipped = [];
  const widths = {};
  const revision = randomUUID();
  await fs.mkdir(outputDir, { recursive: true });
  for (const slot of slots || await loadSlots()) {
    const sizes = [1, 2].map((scale) =>
      getResponsiveRasterDimensions(metadata.width, metadata.height, slot.width * scale, slot.height * scale, slot.fit).width);
    if (sizes[0] !== slot.width || sizes[1] !== slot.width * 2) widths[slot.id] = sizes;
    for (const density of [1, 2]) {
      for (const format of FORMATS) {
        const suffix = density === 2 ? '@2x' : '';
        const output = path.join(outputDir, `${basename}--${slot.id}${suffix}.${format}`);
        const pipeline = resizeResponsiveRaster(sharp(source), metadata.width, metadata.height, slot.width * density, slot.height * density, slot.fit);
        await writeResponsiveRaster(pipeline, format, output);
        generated.push(output);
      }
    }
  }
  const manifest = path.join(outputDir, `${basename}--metadata.json`);
  const temporary = `${manifest}.${revision}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify({ revision, widths }));
    await fs.rename(temporary, manifest);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return { generated, skipped };
}

module.exports = { generateUploadResponsiveVariants, isSupportedRasterUpload, loadSlots };
