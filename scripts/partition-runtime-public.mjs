#!/usr/bin/env node
// Preserve every staged media URL; make each Docker registry transfer small.
// Stable path hashing keeps unaffected layers reusable across catalog updates.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

const [input, output] = process.argv.slice(2)
if(!input||!output)throw Error('Usage: partition-runtime-public.mjs STAGED_PUBLIC LAYER_DIRECTORY')
const source=path.resolve(input), root=path.resolve(output)
if(root===source||root.startsWith(source+path.sep)||fs.existsSync(root))throw Error('Use a new separate partition directory')
const count=24, maxBytes=320*1024*1024
const layers=Array.from({length:count},(_,i)=>({dir:path.join(root,String(i).padStart(2,'0')),files:0,bytes:0}))
for(const layer of layers)fs.mkdirSync(layer.dir,{recursive:true})
function visit(dir){
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
    const full=path.join(dir,entry.name), rel=path.relative(source,full)
    if(entry.isDirectory()){
      fs.mkdirSync(path.join(layers[0].dir,rel),{recursive:true})
      visit(full)
      continue
    }
    if(!entry.isFile())throw Error('Unexpected non-file: '+rel)
    const index=createHash('sha256').update(rel.split(path.sep).join('/')).digest().readUInt32BE(0)%count
    const layer=layers[index], target=path.join(layer.dir,rel)
    const size=fs.statSync(full).size
    if(layer.bytes+size>maxBytes)throw Error('Media layer exceeds 320 MiB; rebalance partitions: '+layer.dir)
    fs.mkdirSync(path.dirname(target),{recursive:true})
    try{fs.linkSync(full,target)}catch(e){if(e.code!=='EXDEV')throw e;fs.copyFileSync(full,target)}
    layer.files++;layer.bytes+=size
  }
}
visit(source)
const files=layers.reduce((sum,l)=>sum+l.files,0)
if (!files)throw Error('Empty runtime public tree')
console.log('[runtime-public-layers]',JSON.stringify({files,bytes:layers.reduce((sum,l)=>sum+l.bytes,0),layers:layers.map(({files,bytes})=>({files,bytes})),maxBytes:Math.max(...layers.map(l=>l.bytes))}))
