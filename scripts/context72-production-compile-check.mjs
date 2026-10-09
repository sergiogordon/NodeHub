import {build} from 'esbuild';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function compilePublicGraph(root) {
 const result=await build({absWorkingDir:resolve(root),entryPoints:['server/cloudflare-worker.mjs'],bundle:true,write:false,format:'esm',platform:'node',external:['node:*','cloudflare:workers'],metafile:true});
 return {sha256:digest(result.outputFiles[0].contents),dependencies:Object.keys(result.metafile.inputs).sort()};
}
if(import.meta.url.endsWith(process.argv[1]??'never')) {
 const baseline=await compilePublicGraph(process.argv[2]),candidate=await compilePublicGraph(process.argv[3]);
 if(JSON.stringify(baseline)!==JSON.stringify(candidate))throw Error('PUBLIC_COMPILED_GRAPH_CHANGED');
 console.log(JSON.stringify({publicCompiledGraphIdentical:true,...candidate},null,2));
}
