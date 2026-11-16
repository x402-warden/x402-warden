// Generate once, serialize once, and execute independent guard processes.
// Usage: node tools/differential/run.mjs [--full] [--python PATH] [--cases FILE]
import {spawn} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,existsSync,openSync,closeSync,readdirSync,unlinkSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {generators,counts,seed} from '../../packages/x402-warden/dist/test/property-generators.js';
const require=createRequire(new URL('../../packages/x402-warden/package.json',import.meta.url));
const fc=require('fast-check');
const root=fileURLToPath(new URL('../../',import.meta.url));
const args=process.argv.slice(2);
const option=name=>args.includes(name)?args[args.indexOf(name)+1]:undefined;
const full=args.includes('--full');
const python=option('--python')??process.env.PYTHON??(existsSync(resolve(root,'packages/x402-warden-py/.venv/Scripts/python.exe'))?resolve(root,'packages/x402-warden-py/.venv/Scripts/python.exe'):'python');
const corpus=option('--cases')?JSON.parse(readFileSync(option('--cases'),'utf8')):Object.entries(generators).flatMap(([group,generator])=>fc.sample(generator,{seed,numRuns:full?counts[group]:500}).map((input,index)=>({group,index,input})));
const directory=resolve(root,'verification/differential');mkdirSync(directory,{recursive:true});
for(const name of readdirSync(directory))if(/^G[1-6]-\d+\.json$/.test(name))unlinkSync(resolve(directory,name));
const serialized=JSON.stringify(corpus);
writeFileSync(resolve(directory,'cases.json'),serialized+'\n');
async function run(exe,argv,input) {
  try {return await runPiped(exe,argv,input);}
  catch(error) {if(process.platform!=='win32'||error.code!=='EPERM')throw error;}
  // Some managed Windows sandboxes deny anonymous subprocess pipes. The same
  // serialized protocol can use inherited file handles there, without a shell.
  if(process.platform==='win32') {
    const inputPath=resolve(directory,'stdin.json'),outPath=resolve(directory,'stdout.json'),errPath=resolve(directory,'stderr.log');
    writeFileSync(inputPath,input);
    const fds=[openSync(inputPath,'r'),openSync(outPath,'w'),openSync(errPath,'w')];
    try {
      await new Promise((resolve,reject)=>{
        const child=spawn(exe,argv,{cwd:root,windowsHide:true,stdio:fds,env:{...process.env,PYTHONIOENCODING:'utf-8'}});
        const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error(`${exe}: hard timeout after 180s`));},180000);
        child.on('error',e=>{clearTimeout(timer);reject(e);});
        child.on('exit',code=>{clearTimeout(timer);code===0?resolve():reject(Error(`${exe} failed (${code}): ${readFileSync(errPath,'utf8')}`));});
      });
      return JSON.parse(readFileSync(outPath,'utf8'));
    } finally {for(const fd of fds)closeSync(fd);}
  }
}
async function runPiped(exe,argv,input) {
  return new Promise((resolve,reject)=>{
    const child=spawn(exe,argv,{cwd:root,windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8'}});
    let stdout='',stderr='';
    const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error(`${exe}: hard timeout after 180s`));},180000);
    child.stdout.setEncoding('utf8').on('data',x=>{stdout+=x;});
    child.stderr.setEncoding('utf8').on('data',x=>{stderr+=x;});
    child.on('error',e=>{clearTimeout(timer);reject(e);});
    child.on('close',code=>{clearTimeout(timer);if(code!==0)reject(Error(`${exe} failed (${code}): ${stderr}`));else {try{resolve(JSON.parse(stdout));}catch(e){reject(e);}}});
    child.stdin.on('error',e=>reject(e));
    child.stdin.end(input);
  });
}
const ts=await run(process.execPath,[resolve(root,'tools/differential/ts.mjs')],serialized);
const py=await run(python,[resolve(root,'tools/differential/python.py')],serialized);
const pythonVersions=await run(python,[resolve(root,'tools/differential/python.py'),'--versions'],'');
assert.equal(ts.length,corpus.length);assert.equal(py.length,corpus.length);
let differences=0;
for(let i=0;i<corpus.length;i++) {
  try{assert.deepEqual(ts[i],py[i]);}catch {
    differences++;
    const destination=resolve(directory,`${corpus[i].group}-${corpus[i].index}.json`);
    writeFileSync(destination,JSON.stringify({seed,case:corpus[i],ts:ts[i],python:py[i]},null,2)+'\n');
    if(differences<=10)console.error(`Difference: ${destination}`);
  }
}
const record={seed,python:{seed,derandomize:true},mode:full?'full':'500',counts:Object.fromEntries(Object.keys(generators).map(g=>[g,corpus.filter(c=>c.group===g).length])),total:corpus.length,differences,versions:{fastCheck:require('fast-check/package.json').version,c8:require('c8/package.json').version,...pythonVersions},corpus:'verification/differential/cases.json'};
writeFileSync(resolve(directory,'record.json'),JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify(record));
if(differences)process.exitCode=1;
