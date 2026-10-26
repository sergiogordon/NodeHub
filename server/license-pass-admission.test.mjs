import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyCCVAdmission, CCV_ADMISSION_URL, CCV_ADMISSION_ORIGIN, requiresCCVAdmission } from './license-pass-admission.mjs';
const demand = { requestKey:'22222222-2222-4222-8222-222222222222', email:'synthetic@example.com', tokenHash:'a'.repeat(64) };
const proof = { version:1, admitted:true, widgetTokenHash:demand.tokenHash };
test('CCV admission transport is pinned, bounded, read-only and bound to the current widget', async () => {
  let called=0;
  assert.equal(await verifyCCVAdmission(demand, async (url,options)=>{
    called++;
    assert.equal(url,CCV_ADMISSION_URL);
    assert.equal(options.method,'POST');
    assert.equal(options.redirect,'manual');assert.equal(options.credentials,'omit');assert.equal(options.cache,'no-store');
    assert.deepEqual(JSON.parse(options.body),{requestKey:demand.requestKey,email:demand.email});
    assert.equal(options.headers.authorization,undefined);
    return Response.json(proof);
  }),true);
  assert.equal(called,1);
  assert.equal(requiresCCVAdmission({allowedOrigins:[CCV_ADMISSION_ORIGIN]}),true);
  assert.equal(requiresCCVAdmission({allowedOrigins:['https://other.example']}),false);
});
for(const [name,response] of [
  ['wrong widget',()=>Response.json({...proof,widgetTokenHash:'b'.repeat(64)})],
  ['unknown demand',()=>Response.json({version:1,admitted:false})],
  ['redirect',()=>new Response(null,{status:302})],
  ['outage',()=>new Response(null,{status:503})],
  ['malformed',()=>new Response('{')],
  ['oversized',()=>new Response('x'.repeat(1025))],
])test(`CCV proof ${name} cannot elevate admission`,async()=>{assert.equal(await verifyCCVAdmission(demand,async()=>response()),false);});
test('invented malformed keys do not dispatch proof requests',async()=>{
  let calls=0;assert.equal(await verifyCCVAdmission({...demand,requestKey:'invented-key'},async()=>{calls++;return Response.json(proof);}),false);assert.equal(calls,0);
});
