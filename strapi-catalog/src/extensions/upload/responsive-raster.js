'use strict';

const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');

function getResponsiveRasterDimensions(sourceWidth, sourceHeight, targetWidth, targetHeight, fit = 'cover') {
  if (fit === 'inside') {
    const scale = Math.min(1, targetWidth / sourceWidth, targetHeight / sourceHeight);
    return {
      width: Math.max(1, Math.round(sourceWidth * scale)),
      height: Math.max(1, Math.round(sourceHeight * scale)),
    };
  }

  const widthScale = sourceWidth / targetWidth;
  const heightScale = sourceHeight / targetHeight;
  const sourceScale = fit === 'contain' ? Math.max(widthScale, heightScale) : Math.min(widthScale, heightScale);
  const scale = Math.min(1, sourceScale);
  return {
    width: Math.max(1, Math.round(targetWidth * scale)),
    height: Math.max(1, Math.round(targetHeight * scale)),
  };
}

function resizeResponsiveRaster(pipeline, sourceWidth, sourceHeight, targetWidth, targetHeight, fit = 'cover') {
  const { width, height } = getResponsiveRasterDimensions(sourceWidth, sourceHeight, targetWidth, targetHeight, fit);
  return pipeline.resize(width, height, {
    fit: fit === 'inside' ? 'fill' : fit,
    kernel: 'lanczos3',
    position: 'centre',
    withoutEnlargement: true,
    background: { r: 238, g: 238, b: 238, alpha: 1 },
  });
}

async function writeResponsiveRaster(pipeline, format, output) {
  if (format === 'avif') pipeline.avif({ lossless: true, chromaSubsampling: '4:4:4', effort: 2 });
  else if (format === 'webp') pipeline.webp({ lossless: true, effort: 3 });
  else if (format === 'png') pipeline.png({ compressionLevel: 9, adaptiveFiltering: true });
  else throw new Error(`Unsupported responsive raster format: ${format}`);

  const temporary = `${output}.${randomUUID()}.tmp`;
  try {
    await pipeline.toFile(temporary);
    await fs.rename(temporary, output);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

module.exports = { getResponsiveRasterDimensions, resizeResponsiveRaster, writeResponsiveRaster };
