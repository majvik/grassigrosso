#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'

const read = (relativePath) => fs.readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8')
const schema = JSON.parse(read('strapi-catalog/src/api/product/content-types/product/schema.json'))
const feed = read('strapi-catalog/src/api/catalog/controllers/catalog-feed.js')
const snapshot = JSON.parse(read('public/catalog-products.snapshot.json')).items
const db = new Database(fileURLToPath(new URL('../strapi-catalog/database/seed/data.db', import.meta.url)), { readonly: true, fileMustExist: true })
const seed = db.prepare('select slug, firmness_side_1, firmness_side_2 from products where is_active=1').all()
db.close()
for (const field of ['firmness_side1','firmness_side2']) {
  assert.deepEqual(schema.attributes[field], {
    displayName: field === 'firmness_side1' ? 'Жесткость стороны 1 (1–10)' : 'Жесткость стороны 2 (1–10)',
    type:'integer', min:1, max:10,
  })
  const apiField=field==='firmness_side1'?'firmnessSide1':'firmnessSide2'
  assert.match(feed,new RegExp(`${apiField}: Number\\.isInteger\\(row\\.${field}\\)`))
}
const bySlug=new Map(snapshot.map(p=>[p.slug,p]))
assert.equal(seed.length,32)
assert.equal(bySlug.size,seed.length)
for (const row of seed) {
  const product=bySlug.get(row.slug)
  assert(product,row.slug)
  for(const [dbKey,apiKey] of [['firmness_side_1','firmnessSide1'],['firmness_side_2','firmnessSide2']]){
    const score=row[dbKey]
    assert(score===null||(Number.isInteger(score)&&score>=1&&score<=10),row.slug+' invalid score')
    assert.equal(product[apiKey]??null,score,row.slug+' '+apiKey)
  }
}
// Explicit current customer CSV order, not the retired PDF's reversed order.
assert.deepEqual([bySlug.get('relax-plus').firmnessSide1,bySlug.get('relax-plus').firmnessSide2],[7,5])
assert.equal(bySlug.get('relax-plus').firmness,'dualFirmness')
console.log('Catalog firmness score contract PASS: 32 accepted seed → snapshot records, customer CSV order')
