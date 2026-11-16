import {readFileSync} from 'node:fs';
import {runCase} from '../../packages/x402-warden/dist/test/property-runner.js';
const cases=JSON.parse(readFileSync(0,'utf8'));
const results=[];
for(const {group,input} of cases)results.push(await runCase(group,input));
console.log(JSON.stringify(results));
