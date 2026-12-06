'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getStrapiPublicDir } = require('./prefer-avif');

function readUploadResponsiveMetadata(url, publicDir = getStrapiPublicDir()) {
  const pathname = String(url || '').split(/[?#]/)[0];
  if (!/^\/uploads\/[^/]+\.[^.]+$/.test(pathname)) return undefined;
  const stem = path.parse(pathname).name;
  try {
    const metadata = JSON.parse(fs.readFileSync(path.join(publicDir, 'uploads', 'responsive', `${stem}--metadata.json`), 'utf8'));
    if (/^[a-f0-9-]{36}$/.test(metadata?.revision) && metadata.widths && typeof metadata.widths === 'object') {
      return metadata;
    }
  } catch {
    // Older uploads are covered by the widths index bundled with the frontend.
  }
}

module.exports = { readUploadResponsiveMetadata };
