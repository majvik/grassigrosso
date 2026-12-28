#!/usr/bin/env node
// Regenerate the exact media exclusion block after an authored catalogue change.
// First run prepare-runtime-public.mjs with a new staging directory.
import fs from 'node:fs'
import path from 'node:path'
const target=process.argv[2];if(!target)throw Error('Usage: node scripts/update-docker-media-ignore.mjs STAGED_PUBLIC [--verify]')
const original='strapi-catalog/public/uploads/responsive', staged=path.join(target,'uploads/responsive')
const registry='scripts/fixtures/catalog-local-only-responsive-paths.json'
// Persist the historical names: a fresh checkout does not contain ignored
// local derivatives, but must produce exactly the same exclusion rules.
const prior=fs.existsSync(registry)?JSON.parse(fs.readFileSync(registry,'utf8')).filenames:[]
if(!Array.isArray(prior))throw Error('Invalid local-only media registry')
const present=fs.readdirSync(original).filter(name=>fs.statSync(path.join(original,name)).isFile())
const historical=new Set(prior)
for(const name of present)if(!fs.existsSync(path.join(staged,name)))historical.add(name)
const nextRegistry=JSON.stringify({version:1,filenames:[...historical].sort()},null,2)+'\n'
const families=new Map(), skip=[]
for(const filename of new Set([...present,...historical])){
  if(!/^[A-Za-z0-9_@.-]+$/.test(filename))throw Error(`Unsafe variant filename: ${filename}`)
  const stem=filename.split('--')[0], list=families.get(stem)||[]
  list.push({filename,keep:fs.existsSync(path.join(staged,filename))});families.set(stem,list)
}
if(process.argv.includes('--verify')){
  if(!fs.existsSync(registry)||fs.readFileSync(registry,'utf8')!==nextRegistry)throw Error('Local-only media registry must be regenerated')
}else fs.writeFileSync(registry,nextRegistry)
let count=0
for(const [stem,list] of families){
  const unused=list.filter(x=>!x.keep);if(!unused.length)continue
  count+=unused.length
  if(unused.length===list.length&&stem!==list[0].filename)skip.push(`${original}/${stem}--*`)
  else for(const {filename} of unused)skip.push(`${original}/${filename}`)
}
const start='# BEGIN GENERATED UNASSIGNED MEDIA VARIANTS',end='# END GENERATED UNASSIGNED MEDIA VARIANTS'
const block=`${start}\n# Regenerate with scripts/prepare-runtime-public.mjs and scripts/update-docker-media-ignore.mjs.\n${skip.sort().join('\n')}\n${end}\n`
// Keep historical local-only derivatives out of both Git and Docker. Recompute
// both blocks after every catalogue update so newly linked assets can be staged.
for(const filename of ['.dockerignore','.gitignore']){
  const old=fs.readFileSync(filename,'utf8'), i=old.indexOf(start), j=old.indexOf(end)
  const next=i<0?old.trimEnd()+'\n\n'+block:old.slice(0,i)+block+old.slice(j+end.length).replace(/^\n/,'')
  if(process.argv.includes('--verify')){if(old!==next)throw Error(filename+' media exclusion block must be regenerated')}
  else fs.writeFileSync(filename,next)
}
console.log(`Docker context exclusions: ${count} unused variants, ${skip.length} precise patterns.`)
