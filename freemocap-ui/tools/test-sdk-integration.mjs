import {build} from 'esbuild';
import {readdirSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const output='../.test-artifacts/sdk-integration';
mkdirSync(output,{recursive:true});
const specialized=new Set(['camera-server-settings.test.ts','camera-control-requests.test.ts','operation-progress.test.tsx',
 'Checkbox.test.tsx','ValueSelector.test.tsx','stage-layout.test.ts','processing-outline.test.tsx','detector-setting-rows.test.tsx',
 'realtime-switches.test.ts']);
function tests(directory){return readdirSync(directory,{withFileTypes:true}).flatMap(entry=>
 entry.isDirectory()?tests(`${directory}/${entry.name}`):/\.test\.tsx?$/.test(entry.name)&&!specialized.has(entry.name)?[`${directory}/${entry.name}`]:[]);}
const inputs=tests('src');
const outputs=inputs.map(file=>`${output}/${file.split('/').at(-1).replace(/\.tsx?$/,'.cjs')}`);
await Promise.all(inputs.map((file,index)=>build({entryPoints:[file],outfile:outputs[index],bundle:true,
 platform:'node',format:'cjs',external:['cbor-extract'],loader:{'.yaml':'text','.webp':'dataurl'}})));
const commands=[['--test',...outputs],
 ['tools/test-camera-settings.mjs',`${output}/camera-server-settings.test.cjs`],
 ['tools/test-camera-settings.mjs',`${output}/camera-control-requests.test.cjs`,'src/store/slices/cameras/camera-control-requests.test.ts'],
 ['src/components/pipeline-progress/run-operation-progress-tests.mjs'],
 ['src/components/realtime-processing/run-realtime-processing-tests.mjs']];
const env={...process.env,NODE_OPTIONS:`${process.env.NODE_OPTIONS??''} --import=${pathToFileURL('tools/forbid-requests.mjs')}`};
for(const command of commands){const result=spawnSync(process.execPath,command,{stdio:'inherit',env});if(result.status!==0)process.exit(result.status??1);}
