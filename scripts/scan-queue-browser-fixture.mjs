// Local synthetic browser harness. No provider calls, sends, credentials or production data.
import { createServer as createViteServer } from 'vite';
import {createServer} from 'node:http';
import { createBffServer } from '../server/bff.mjs';
import { authenticatedReadsFixture as fixture } from '../server/fixtures.mjs';
const origin='http://127.0.0.1:5197';
const rec=fixture.messagingDetail.conversation;
rec.messages=[{...rec.messages[0],id:'synthetic-latest',body:'How can I check my connection?',sentAt:new Date().toISOString(),senderUserId:rec.conversation.uloUserId,readAt:null}];
const licenseId=rec.conversation.licenseId,conversationId=rec.conversation.id;
const bff=createBffServer({env:{SUPPORT_ASSIST_FIXTURE_RUNS:'1'},config:{mode:'fixture',demoSessionEnabled:true,allowedOrigins:[origin]}});
await new Promise(resolve=>bff.listen(0,'127.0.0.1',resolve));
const bffOrigin=`http://127.0.0.1:${bff.address().port}`;
const detail=(await (await fetch(`${bffOrigin}/api/licenses/messaging?licenseId=${licenseId}&page=1`)).json()).data;
const stamp=new Date().toISOString();
const latestId=detail.conversation.messages.at(-1).id;
const run={runId:'synthetic-run',scopeId:detail.conversationRef,conversationRef:detail.conversationRef,licenseId,latestMessageId:latestId,unansweredMessageIds:[latestId],availability:'generated',customerDraft:'Thanks for sharing the details. Please check your connection and reopen the app.',historyPartial:false,reviewReasons:['operator_review'],deliveryPermission:'copy_only',summary:'Synthetic saved draft ready',reason:null,approvedAt:null,copiedAt:null,verifiedSentAt:null,createdAt:stamp,updatedAt:stamp};
let delayedRead=null, releaseRead=null, delayedStart=null, releaseStart=null, armedRead=false, armedStart=false, failPause=false, failSave=false, armedAdvance=false, releaseAdvance=null;
let batch=null,stats={starts:0,advances:0,reads:0,paid:0,sends:0},mode='new',scanPage=0;
const makeItem=()=>({itemId:'synthetic-item',licenseId,conversationId,alias:'Synthetic operator',latestMessageId:latestId,runId:run.runId,state:'generated',reason:null,edit:null});
function makeBatch(state='ready',items=[]){return{batchId:'synthetic-batch',revision:1,state,reason:null,limit:4,inspected:items.length,pages:1,discoveryDone:state==='completed',cursor:null,items,lease:null};}
const vite=await createViteServer({server:{middlewareMode:true,proxy:{'/api':{target:bffOrigin,changeOrigin:false}}}});
const ui=createServer(async(req,res)=>{
 const next=()=>vite.middlewares(req,res,()=>{res.writeHead(404);res.end();});
 const url=new URL(req.url,origin),json=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
 if(url.pathname==='/__qa/state')return json({mode,...stats,scanPage,batchId:batch?.batchId,readPending:Boolean(releaseRead),startPending:Boolean(releaseStart)});
 if(url.pathname==='/__qa/delay-advance'){armedAdvance=true;return json({ok:true});}
 if(url.pathname==='/__qa/release-advance'){releaseAdvance?.();releaseAdvance=null;return json({ok:true});}
 if(url.pathname==='/__qa/fail-pause'){failPause=true;return json({ok:true});}
 if(url.pathname==='/__qa/fail-save'){failSave=true;return json({ok:true});}
 if(url.pathname==='/__qa/delay-read'){armedRead=true;return json({ok:true});}
 if(url.pathname==='/__qa/delay-start'){armedStart=true;return json({ok:true});}
 if(url.pathname==='/__qa/release-read'){releaseRead?.();releaseRead=null;return json({ok:true});}
 if(url.pathname==='/__qa/release-start'){releaseStart?.();releaseStart=null;return json({ok:true});}
 if(url.pathname==='/__qa/reset'){
  mode=url.searchParams.get('mode')??'new';failPause=false;failSave=false;stats={starts:0,advances:0,reads:0,paid:0,sends:0};scanPage=0;
  batch=mode==='saved'?makeBatch('completed',[makeItem()]):mode==='empty'?makeBatch('completed'):mode==='paused'?{...makeBatch('paused'),reason:'OWNER_BETA_PAUSED'}:null;
  return json({ok:true});
 }
 if(url.pathname==='/api/licenses/messaging/draft-batch'){
  let body='';for await(const chunk of req)body+=chunk;
  const command=body?JSON.parse(body):null;stats.reads++;
  if(command?.action==='start'){stats.starts++;if(mode==='blocked')return json({ok:false,error:{code:'OWNER_BETA_PAUSED'}},423);batch={...makeBatch(),batchId:'new-batch-'+stats.starts};if(armedStart){armedStart=false;delayedStart=new Promise(r=>{releaseStart=r;});await delayedStart;}}
  if(command?.action==='advance'){stats.advances++;if(armedAdvance){armedAdvance=false;await new Promise(r=>{releaseAdvance=r;});}await new Promise(resolve=>setTimeout(resolve,900));batch=stats.advances===1?{...makeBatch('ready',[makeItem()]),batchId:batch.batchId}:{...makeBatch('completed',[makeItem()]),batchId:batch.batchId};}
  if(command?.action==='pause'&&failPause){failPause=false;return json({ok:false,error:{code:'MESSAGE_DRAFT_BATCH_PAUSE_FAILED'}},503);}
  if(command?.action==='save'&&failSave){return json({ok:false,error:{code:'MESSAGE_DRAFT_BATCH_SAVE_FAILED'}},503);}
  if(command?.action==='pause'||command?.action==='cancel')batch={...batch,state:command.action==='pause'?'paused':'cancelled',revision:batch.revision+1};
  const saved=structuredClone({available:true,batch,run:url.searchParams.has('itemId')?run:null});if(!command&&armedRead){armedRead=false;delayedRead=new Promise(r=>{releaseRead=r;});await delayedRead;}return json({version:1,ok:true,data:saved});
 }
 if(url.pathname.startsWith('/api/licenses/messaging/scan')){
  if(req.method==='POST'){scanPage++;for await(const _ of req){ /* drain request body */ };}
  const complete=scanPage>=2;
  return json({version:1,ok:true,data:{run:{tenantId:'synthetic-account',runId:'synthetic-scan',startedBy:'synthetic',startedAt:stamp,completedAt:stamp,updatedAt:stamp,state:req.method==='POST'?'running':complete?'completed':'partial',mode:'scan',nextCursor:complete?null:'cursor04',coverage:{state:complete?'complete':'partial',source:'synthetic',reason:complete?null:'MORE_UNREAD_CONVERSATIONS',discoveredAt:stamp},candidateCount:complete?1:0,processedCount:complete?1:0,draftCount:0,reviewCount:complete?1:0,escalationCount:0,noActionCount:0,failureCount:0,skippedCount:0,errorCode:null},items:[]}});
 }
 if(url.pathname==='/scan-repair-qa'){
  res.setHeader('content-type','text/html');res.end(await vite.transformIndexHtml(req.url,`<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>NodeHub synthetic repair QA</title></head><body><div id="root"></div><script type="module">import React,{useState,useEffect}from'react';import{createRoot}from'react-dom/client';import{MessagesWorkspace}from'/src/components/messages-workspace.tsx';import'/src/index.css';function Host(){const[revision,setRevision]=useState(0),[stats,setStats]=useState({});useEffect(()=>{const t=setInterval(()=>fetch('/__qa/state').then(r=>r.json()).then(setStats),500);return()=>clearInterval(t);},[]);return React.createElement('main',{style:{padding:24,maxWidth:1400,margin:'auto'}},React.createElement('h1',null,'Synthetic NodeHub repair QA'),React.createElement('p',null,'Local fixtures only. No paid calls or sends.'),React.createElement('button',{onClick:()=>setRevision(v=>v+1)},'Replace callback identity'),...['delay-read','release-read','delay-start','release-start','fail-pause','fail-save','delay-advance','release-advance'].map(action=>React.createElement('button',{onClick:()=>fetch('/__qa/'+action)},action)),...['new','saved','empty','paused','blocked'].map(mode=>React.createElement('button',{onClick:async()=>{await fetch('/__qa/reset?mode='+mode);location.reload();}},'Scenario '+mode)),React.createElement('p',{role:'status',style:{overflowWrap:'anywhere'}},JSON.stringify(stats)),React.createElement(MessagesWorkspace,{key:'same-account',missing:[],scopeKey:'synthetic',historyContext:{identity:'synthetic',revision:1,onUnauthorized:()=>setRevision(v=>v+1)},data:{messaging:{conversationCount:1}},communityAvailable:false}),React.createElement('p',null,'Host renders: '+revision));}document.documentElement.dataset.theme='dark';createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(Host)));</script></body></html>`));return;
 }
 next();
});
await new Promise(resolve=>ui.listen(5197,'127.0.0.1',resolve));console.log(origin+'/scan-repair-qa');
process.on('SIGTERM',async()=>{await vite.close();bff.close();process.exit();});
