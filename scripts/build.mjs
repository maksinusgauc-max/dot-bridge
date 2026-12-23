import {readFile,mkdir,writeFile,copyFile} from 'node:fs/promises';
const local=process.argv.includes('--example');
const manifest=JSON.parse(await readFile(local?'.openai/hosting.example.json':'.openai/hosting.json','utf8'));
if(!manifest.project_id || (!local && manifest.project_id.startsWith('REPLACE_')) || manifest.r2!=='BRIDGE' || !manifest.capabilities?.includes('mcp'))
  throw Error('Configure project_id, R2 BRIDGE and MCP in .openai/hosting.json first.');
for(const dir of ['dist/server','dist/.openai'])await mkdir(dir,{recursive:true});
await copyFile('worker/index.js','dist/server/index.js');
await writeFile('dist/.openai/hosting.json',JSON.stringify(manifest,null,2));
console.log(local ? 'Example configuration for local validation only. Do not deploy.' : 'Built dist');
