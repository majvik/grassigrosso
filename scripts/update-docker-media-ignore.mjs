#!/usr/bin/env node
// Regenerate the exact media exclusion block after an authored catalogue change.
// First run prepare-runtime-public.mjs with a new staging directory.
import fs from 'node:fs'
import path from 'node:path'
const target=process.argv[2];if(!target)throw Error('Usage: node scripts/update-docker-media-ignore.mjs STAGED_PUBLIC [--verify]')
const original='strapi-catalog/public/uploads/responsive', staged=path.join(target,'uploads/responsive')
const families=new Map(), skip=[]
for(const filename of fs.readdirSync(original)){
  if(!fs.statSync(path.join(original,filename)).isFile())continue
  if(!/^[A-Za-z0-9_@.-]+$/.test(filename))throw Error(`Unsafe variant filename: ${filename}`)
  const stem=filename.split('--')[0], list=families.get(stem)||[]
  list.push({filename,keep:fs.existsSync(path.join(staged,filename))});families.set(stem,list)
}
let count=0
for(const [stem,list] of families){
  const unused=list.filter(x=>!x.keep);if(!unused.length)continue
  count+=unused.length
  if(unused.length===list.length&&stem!==list[0].filename)skip.push(`${original}/${stem}--*`)
  else for(const {filename} of unused)skip.push(`${original}/${filename}`)
}
const start='# BEGIN GENERATED UNASSIGNED MEDIA VARIANTS',end='# END GENERATED UNASSIGNED MEDIA VARIANTS'
const block=`${start}\n# Regenerate with scripts/prepare-runtime-public.mjs and scripts/update-docker-media-ignore.mjs.\n${skip.sort().join('\n')}\n${end}\n`
const old=fs.readFileSync('.dockerignore','utf8'), i=old.indexOf(start), j=old.indexOf(end)
const next=i<0?old.trimEnd()+'\n\n'+block:old.slice(0,i)+block+old.slice(j+end.length).replace(/^\n/,'')
if(process.argv.includes('--verify')){if(old!==next)throw Error('Docker media exclusion block must be regenerated')}
else fs.writeFileSync('.dockerignore',next)
console.log(`Docker context exclusions: ${count} unused variants, ${skip.length} precise patterns.`)
