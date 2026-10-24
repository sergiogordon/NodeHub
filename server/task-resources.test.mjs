import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
const bundle=await build({stdin:{contents:"export * from './src/lib/task-resources'; export * from './src/lib/resource-state';",resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,platform:'node',format:'cjs',logLevel:'silent'});
const module={exports:{}};
new Function('require','module','exports',bundle.outputFiles[0].text)(createRequire(import.meta.url),module,module.exports);
const {warmTasks,startTaskReport,startTaskPage,clearResourceCache,readResourceCache,taskReportKey}=module.exports;
const tick=()=>new Promise(resolve=>setTimeout(resolve,10));
function response(path,data){return Response.json({version:1,route:path.split('?')[0],state:'ok',data,sources:[]});}

test('sign-in warms all task windows and pages; navigation reuses them without requests',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;clearResourceCache();});
 const calls=[];
 globalThis.fetch=async path=>{calls.push(path);return response(path,{state:'ready',window:new URL(path,'http://local').searchParams.get('window'),allocations:[]});};
 const stop=warmTasks('wallet','session',()=>assert.fail('unauthorized'));
 await tick();await tick();assert.equal(calls.length,8);
 const report=[],pages=[];
 const a=startTaskReport('wallet','session','all',v=>report.push(v),()=>{});
 const b=startTaskPage('wallet','session',{window:'all'},v=>pages.push(v),()=>{});
 assert.equal(report[0].loading,false);assert.equal(pages[0].loading,false);
 await tick();assert.equal(calls.length,8);a();b();stop();
 assert.equal(readResourceCache(taskReportKey('session','all'),'different-session',taskReportKey('session','all')),null);
});

test('leaving a page does not cancel its shared startup request; logout rejects late data',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;clearResourceCache();});
 let resolve,signal;
 globalThis.fetch=async(path,init)=>{signal=init.signal;return new Promise(r=>{resolve=()=>r(response(path,{state:'ready'}));});};
 const stopWarm=warmTasks('wallet','session-a',()=>{});
 const stopPage=startTaskReport('wallet','session-a','all',()=>{},()=>{});
 await tick();stopPage();assert.equal(signal.aborted,false);
 clearResourceCache('session-a');assert.equal(signal.aborted,true);resolve();await tick();
 assert.equal(readResourceCache(taskReportKey('session-a','all'),'session-a',taskReportKey('session-a','all')),null);
 stopWarm();
});

test('cold partial rows are published without claiming report readiness',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;clearResourceCache();});
 let calls=0;
 globalThis.fetch=async path=>response(path,++calls===1?{state:'building',allocations:[{id:'first'}]}:{state:'ready',allocations:[{id:'first'},{id:'second'}]});
 const values=[];const stop=startTaskPage('wallet','session',{window:'all'},v=>values.push(v),()=>{});
 await new Promise(resolve=>setTimeout(resolve,140));
 assert.ok(values.some(v=>v.data?.state==='building'&&v.data.allocations.length===1&&v.loading&&v.partial));
 assert.equal(values.at(-1).data.state,'ready');assert.equal(values.at(-1).loading,false);stop();
});
