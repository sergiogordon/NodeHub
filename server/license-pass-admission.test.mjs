import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyCCVAdmission, verifyCCVAdmissionWithLead, verifyCCVRevocation, CCV_ADMISSION_URL, CCV_REVOCATION_URL, CCV_ADMISSION_ORIGIN, requiresCCVAdmission } from './license-pass-admission.mjs';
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
  assert.equal(requiresCCVAdmission({allowedOrigins:[]}),false);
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
const revoked = { version:1, revoked:true, widgetTokenHash:demand.tokenHash };
test('CCV revocation callback is pinned, bounded, credential-free and bound to the current widget', async () => {
  let called=0;
  assert.equal(CCV_REVOCATION_URL,`${CCV_ADMISSION_ORIGIN}/api/public/nodehub-revocation`);
  assert.equal(await verifyCCVRevocation(demand, async (url,options)=>{
    called++;
    assert.equal(url,CCV_REVOCATION_URL);
    assert.equal(options.method,'POST');
    assert.equal(options.redirect,'manual');assert.equal(options.credentials,'omit');assert.equal(options.cache,'no-store');
    assert.deepEqual(JSON.parse(options.body),{requestKey:demand.requestKey,email:demand.email});
    assert.equal(options.headers.authorization,undefined);
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json(revoked);
  }),true);
  assert.equal(called,1);
});
for(const [name,response] of [
  ['admission proof',()=>Response.json(proof)],
  ['wrong widget',()=>Response.json({...revoked,widgetTokenHash:'b'.repeat(64)})],
  ['refused',()=>Response.json({version:1,revoked:false})],
  ['string true',()=>Response.json({...revoked,revoked:'true'})],
  ['wrong version',()=>Response.json({...revoked,version:2})],
  ['extra key',()=>Response.json({...revoked,admitted:true})],
  ['array',()=>Response.json([revoked])],
  ['not found',()=>Response.json(revoked,{status:404})],
  ['redirect',()=>new Response(null,{status:302})],
  ['outage',()=>new Response(null,{status:503})],
  ['malformed',()=>new Response('{')],
  ['oversized',()=>new Response(JSON.stringify(revoked)+' '.repeat(1024))],
])test(`CCV revocation ${name} cannot authorize a revoke`,async()=>{assert.equal(await verifyCCVRevocation(demand,async()=>response()),false);});
test('CCV revocation transport errors and malformed demands fail closed without dispatch',async()=>{
  assert.equal(await verifyCCVRevocation(demand,async()=>{throw new Error('synthetic network failure');}),false);
  let calls=0;
  for(const bad of [{...demand,requestKey:'invented-key'},{...demand,email:7},{...demand,tokenHash:'nothex'},null])
    assert.equal(await verifyCCVRevocation(bad,async()=>{calls++;return Response.json(revoked);}),false);
  assert.equal(calls,0);
});


test('lead reference is accepted only from a bound admission proof', async () => {
  const leadId = '11111111-2222-4333-8444-555555555555';
  assert.deepEqual(await verifyCCVAdmissionWithLead(demand, async () => Response.json({ ...proof, leadId })), { admitted: true, leadId });
  assert.equal(await verifyCCVAdmissionWithLead(demand, async () => Response.json({ ...proof, widgetTokenHash: 'b'.repeat(64), leadId })), false);
  assert.deepEqual(await verifyCCVAdmissionWithLead(demand, async () => Response.json(proof)), { admitted: true, leadId: null });
});
