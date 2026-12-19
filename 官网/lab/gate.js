import {execFileSync} from 'node:child_process'
import {readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
export function git(cwd,...args){
  return execFileSync('git',['-c','core.quotepath=false',...args],{cwd,encoding:'utf8'}).trim()
}
export function architecture(files){
  const violations=new Set(),done=new Set(),stack=new Set()
  function visit(name){
    if(stack.has(name))return violations.add('cycle '+name)
    if(done.has(name)||!files[name])return
    stack.add(name)
    const src=files[name]
    for(const [,dep] of src.matchAll(/(?:from\s*|import\s*\(?\s*)['"]\.\/([\w-]+\.js)['"]/g))visit(dep)
    if(/(?:from|import)\s*['"]\.\.\/(?:lab|tests)/.test(src))violations.add('lab import '+name)
    for(const [pattern,allowed] of [
      [/new Agent\s*\(|(?<!['"])\bstreamProxy\s*\(/,['pi-adapter.js']],
      [/\btask\.execute\s*\(/,['agent.js']],
      [/\btransact\s*\(/,['commands.js','tools.js','app.js']],
      [/\brunPiAgent\s*\(/,['pi-adapter.js','agent.js','ai.js']]
    ])if(pattern.test(src)&&!allowed.includes(name))violations.add('entry '+name)
    stack.delete(name);done.add(name)
  }
  Object.keys(files).forEach(visit)
  return [...violations]
}
export function gate(tree,base,owner){
  if(git(tree,'rev-parse','HEAD')!==base)throw Error('base changed')
  const changed=git(tree,'diff','--name-only',base).split('\n')
  if(changed.length!==1||changed[0]!==owner||git(tree,'ls-files','--others','--exclude-standard'))throw Error('protected surface')
  git(tree,'diff','--check',base)
  const folder=join(tree,'官网/admin')
  const files=Object.fromEntries(readdirSync(folder).filter(n=>n.endsWith('.js')).map(n=>[n,readFileSync(join(folder,n),'utf8')]))
  const violations=architecture(files)
  const patch=git(tree,'diff','-U0',base,'--',owner)
  const added=patch.split('\n').filter(l=>l.startsWith('+')&&!l.startsWith('+++'))
  if(added.length>90||added.some(l=>/\b(import|require|fetch|eval|Function|globalThis|process|window|document|Date|setTimeout|WebSocket|TODO|FIXME)\b|\.constructor|__proto__|https?:|@ts-ignore|eslint-disable/.test(l)))violations.push('scope')
  const old=git(tree,'show',base+':'+owner)
  const source=files[owner.split('/').at(-1)].trim()
  const anchor=owner.endsWith('/commands.js')?'export function revertSelectedChanges':'export function compactDomainContext'
  if(!old.includes(anchor)||!source.startsWith(old.slice(0,old.indexOf(anchor))+anchor))violations.push('protected prefix')
  if(owner.endsWith('context-manager.js')&&!source.endsWith(old.slice(old.indexOf('export function buildResumePromptFromCheckpoint'))))violations.push('protected suffix')
  const blocks=new Set()
  const lines=added.map(l=>l.slice(1).trim()).filter(l=>l.length>12)
  for(let i=0;i+5<=lines.length;i++){
    const block=lines.slice(i,i+5).join('\n')
    if(blocks.has(block)||old.includes(block))violations.push('duplicate implementation')
    blocks.add(block)
  }
  if(violations.length)throw Error(violations.join(', '))
  return {violations,additions:added.length}
}
