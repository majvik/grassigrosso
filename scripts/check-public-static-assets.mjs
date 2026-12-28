#!/usr/bin/env node
// Every literal public static media URL in runtime sources must ship in Git.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const tracked=new Set(execFileSync('git',['ls-files','-z','--','public'],{cwd:root,encoding:'utf8'}).split('\0'))
const urls=new Set()
function visit(p){
  const st=fs.statSync(p)
  if(st.isDirectory()){for(const name of fs.readdirSync(p))visit(path.join(p,name));return}
  if(!/\.(?:html|tsx?|jsx?|mjs|css)$/.test(p))return
  for(const [,url] of fs.readFileSync(p,'utf8').matchAll(/["'](\/[^"\x27\s]+\.(?:mp4|webm|png|svg|jpe?g|avif|webp|pdf|docx|woff2?))["']/gi)){
    if(!url.startsWith('/uploads/')&&!url.includes('${'))urls.add(url)
  }
}
for(const name of fs.readdirSync(root).filter(n=>n.endsWith('.html')))visit(path.join(root,name))
visit(path.join(root,'src'))
const failures=[]
for(const url of [...urls].sort()){
  const file='public'+decodeURIComponent(url)
  if(!fs.existsSync(path.join(root,file))||!tracked.has(file))failures.push(file)
}
if(failures.length){console.error('Missing tracked public asset:',failures.join('\n'));process.exit(1)}
console.log(`Public static asset check PASS: ${urls.size} tracked media URLs`)
