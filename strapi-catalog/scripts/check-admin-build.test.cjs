const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

test('Strapi Admin builds without copying runtime uploads', () => {
  const adminBuild = path.join(__dirname, '../dist/build');
  assert.ok(existsSync(path.join(adminBuild, 'index.html')), 'Admin entry point is missing');
  assert.ok(
    !existsSync(path.join(adminBuild, 'uploads')),
    'Uploads must be served from Strapi public/uploads without a copy in the Admin build',
  );
});
