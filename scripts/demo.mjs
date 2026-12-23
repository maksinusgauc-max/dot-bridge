import {readFile,writeFile} from 'node:fs/promises';
const template=await readFile('demo/index.html','utf8');
const code=await readFile('worker/index.js','utf8');
if(!code.includes('export default {')) throw Error('Worker export not found');
const local=code.replace('export default {','const worker = {');
await writeFile('dot-bridge-demo.html',template.replace('/*WORKER*/',()=>local.replaceAll('</script','<\\/script')));
console.log('Open dot-bridge-demo.html in a modern browser. No network or real user data.');
