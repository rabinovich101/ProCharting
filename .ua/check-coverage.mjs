// Verify per-batch file coverage + duplicate detection for analyzer output.
// Usage: node .ua/tmp/check-coverage.mjs [--bad]
import fs from 'node:fs';
const B = JSON.parse(fs.readFileSync('.ua/intermediate/batches.json','utf8'));
const FT = new Set(['file','config','document','service','pipeline','table','schema','resource','endpoint']);
const byBatch = {};
for (const f of fs.readdirSync('.ua/intermediate').filter(x=>/^batch-\d+(-part-\d+)?\.json$/.test(x))) {
  const i = +f.match(/^batch-(\d+)/)[1];
  const b = byBatch[i] ??= {nodes:[],edges:[],parts:0,bad:[]};
  let g; try { g = JSON.parse(fs.readFileSync('.ua/intermediate/'+f,'utf8')); }
  catch(e){ b.bad.push(f+': '+e.message.slice(0,50)); continue; }
  b.nodes.push(...(g.nodes||[])); b.edges.push(...(g.edges||[])); b.parts++;
}
const onlyBad = process.argv.includes('--bad');
let done=0, incomplete=[], notStarted=[], N=0, E=0, dupWarn=[];
for (const spec of B.batches) {
  const i = spec.batchIndex, b = byBatch[i];
  if (!b) { notStarted.push(i); continue; }
  const exp = new Set(spec.files.map(f=>f.path));
  const got = new Set(b.nodes.filter(n=>FT.has(n.type)&&n.filePath).map(n=>n.filePath));
  const miss = [...exp].filter(p=>!got.has(p));
  // duplicate node ids across parts
  const seen=new Set(), dups=new Set();
  for(const n of b.nodes){ if(seen.has(n.id)) dups.add(n.id); seen.add(n.id); }
  // imports parity
  const owed = spec.files.reduce((a,f)=>a+(spec.batchImportData[f.path]||[]).length,0);
  const emitted = b.edges.filter(e=>e.type==='imports').length;
  const ok = miss.length===0 && b.bad.length===0 && dups.size===0;
  if (ok) { done++; N+=b.nodes.length; E+=b.edges.length; }
  else incomplete.push({i, missing:miss.length, exp:exp.size, dups:dups.size, bad:b.bad});
  if (dups.size) dupWarn.push(`batch ${i}: ${dups.size} duplicate node ids (e.g. ${[...dups][0]})`);
  if (ok && emitted !== owed) dupWarn.push(`batch ${i}: imports ${emitted} vs owed ${owed}`);
  if (!onlyBad) console.log(String(i).padStart(3),'parts:'+String(b.parts).padStart(2),
    'files '+String(got.size).padStart(3)+'/'+String(exp.size).padStart(3),
    'nodes:'+String(b.nodes.length).padStart(4),'edges:'+String(b.edges.length).padStart(4),
    'imp '+emitted+'/'+owed, ok?'OK':'INCOMPLETE');
}
console.log('\n=== SUMMARY ===');
console.log('complete:', done, '/', B.totalBatches, ' nodes:', N, ' edges:', E);
if (incomplete.length) console.log('INCOMPLETE:', incomplete.map(x=>`${x.i}(files missing ${x.missing}/${x.exp}${x.dups?`, dup ids ${x.dups}`:''})`).join(', '));
if (dupWarn.length) { console.log('WARNINGS:'); dupWarn.forEach(w=>console.log('  !',w)); }
console.log('NOT STARTED:', notStarted.length ? notStarted.join(', ') : '(none)');
