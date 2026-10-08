import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

test('real workerd native codecs preserve legacy encrypted envelopes, validation and AAD', { timeout: 30000 }, async t => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const config = await readFile(root + 'wrangler.jsonc', 'utf8');
  const source = `import {deriveStorageKey,parseStorageKey,sealString,openString} from './server/storage/cloudflare-crypto.mjs';
    const key=deriveStorageKey(parseStorageKey('ab'.repeat(32)),'codec-compatibility');
    export default {async fetch(request){const b=await request.json(),decode=Uint8Array.fromBase64,encode=Uint8Array.prototype.toBase64;
      if(b.fallback){Uint8Array.fromBase64=undefined;Uint8Array.prototype.toBase64=undefined;}
      try {return Response.json({native:typeof decode==='function'&&typeof encode==='function',value:b.open?await openString(await key,b.value,b.aad):await sealString(await key,b.value,b.aad)});}
      catch(e){return Response.json({error:e.message});}
      finally{Uint8Array.fromBase64=decode;Uint8Array.prototype.toBase64=encode;}}};`;
  const bundled = await build({ stdin: { contents: source, resolveDir: root }, bundle: true, write: false, format: 'esm', platform: 'node', external: ['node:*'] });
  const mf = new Miniflare(convertV4MiniflareOptions({ name: 'storage-codec-compatibility', script: bundled.outputFiles[0].text, modules: true,
    compatibilityDate: config.match(/"compatibility_date"\s*:\s*"([^"]+)"/)[1], compatibilityFlags: JSON.parse(config.match(/"compatibility_flags"\s*:\s*(\[[^\]]*\])/)[1]),
    outboundService: () => assert.fail('No egress permitted') }));
  t.after(() => mf.dispose());
  const call = async body => (await mf.dispatchFetch('https://local.invalid', { method: 'POST', body: JSON.stringify({ aad: 'row-one', ...body }) })).json();
  for (const value of ['', 'Private synthetic unicode 🔐 café', 'a'.repeat(65536)]) {
    const native = await call({ value });
    assert.equal(native.native, true, 'This fixture must exercise actual native workerd codecs');
    const legacy = await call({ value, fallback: true });
    assert.match(native.value, /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    assert.equal((await call({ open: true, value: legacy.value })).value, value);
    assert.equal((await call({ open: true, value: native.value, fallback: true })).value, value);
    for (const envelope of [native.value, legacy.value]) {
      assert.equal((await call({ open: true, value: envelope, aad: 'row-two' })).error, 'STORAGE_DECRYPT_FAILED');
      assert.equal((await call({ open: true, value: envelope, aad: 'row-two', fallback: true })).error, 'STORAGE_DECRYPT_FAILED');
    }
  }
  const sealed = (await call({ value: 'Private fixture' })).value;
  const [version, iv, ciphertext] = sealed.split('.');
  for (const value of ['v2.' + iv + '.' + ciphertext, version + '.' + iv + '.A', version + '.' + iv + '.AA=', version + '.' + iv + '.A+', version + '.' + iv + '.', version + '.A.' + ciphertext]) {
    const native = await call({ open: true, value });
    const legacy = await call({ open: true, value, fallback: true });
    assert.equal(native.error, 'STORAGE_ENVELOPE_INVALID');
    assert.equal(native.error, legacy.error);
  }
  assert.equal((await call({ open: true, value: version + '.' + iv + '.' + ciphertext.slice(0, -4) })).error, 'STORAGE_DECRYPT_FAILED');
  assert.equal((await call({ value: 'a'.repeat(65537) })).error, 'STORAGE_ENVELOPE_INVALID');
});
