// Offline, synthetic workerd CPU sampling. No deployment or external requests.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { readMigrations } from '../server/storage/migration-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const variant = process.argv[2] ?? 'current';
assert.ok(['baseline', 'current'].includes(variant));
const out = root + 'artifacts/community-capacity/' + variant;
await mkdir(out, { recursive: true });
const config = await readFile(root + 'wrangler.jsonc', 'utf8');
const account = privateKeyToAccount(generatePrivateKey());
const baseline = 'd630a1c85c28203ba3e830bb751bc00d97df46da';
const plugins = variant === 'baseline' ? [{ name: 'reviewed-baseline', setup(b) {
  b.onLoad({ filter: /server\/broadcast-community\.mjs$/ }, () => ({ contents: execFileSync('git', ['show', baseline + ':server/broadcast-community.mjs'], { cwd: root, encoding: 'utf8' }), loader: 'js', resolveDir: root + 'server' }));
  b.onLoad({ filter: /server\/storage\/cloudflare-crypto\.mjs$/ }, () => ({ contents: execFileSync('git', ['show', baseline + ':server/storage/cloudflare-crypto.mjs'], { cwd: root, encoding: 'utf8' }), loader: 'js', resolveDir: root + 'server/storage' }));
} }] : [];
const bundled = await build({ entryPoints: [root + 'scripts/fixtures/community-capacity-worker.mjs'], bundle: true, write: false, format: 'esm', platform: 'node', external: ['node:*'], plugins });
const mf = new Miniflare(convertV4MiniflareOptions({ name: 'community-capacity', script: bundled.outputFiles[0].text, modules: true,
  compatibilityDate: config.match(/"compatibility_date"\s*:\s*"([^"]+)"/)[1],
  compatibilityFlags: JSON.parse(config.match(/"compatibility_flags"\s*:\s*(\[[^\]]*\])/)[1]),
  d1Databases: { DB: 'community-capacity-local' }, bindings: { PROFILE_WALLET: account.address }, inspectorPort: 0,
  outboundService: () => assert.fail('No external requests permitted') }));
const report = { variant, baseline, head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  modified: execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim(),
  scope: 'Actual local workerd, encrypted D1, production BFF configuration and authenticated synthetic wallet. CDP CPU sampling is an estimate, not Cloudflare billed invocation CPU. Native off-isolate work and cold module startup are not established. Node wall times are reported separately and are not used as CPU evidence.',
  cases: [] };
const summary = values => { const a = [...values].sort((x, y) => x - y); return { min: a[0], median: a[Math.floor(a.length / 2)], p95: a[Math.ceil(a.length * .95) - 1], max: a.at(-1) }; };
let cookie = '', socket;
const request = async (path, body, headers = {}, status = 200) => {
  const response = await mf.dispatchFetch('https://capacity.nodehub.invalid' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { host: 'capacity.nodehub.invalid', origin: 'https://capacity.nodehub.invalid', cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.equal(response.status, status, await response.clone().text());
  const cookies = response.headers.getSetCookie();
  if (cookies.length) cookie = cookies.map(c => c.split(';')[0]).join('; ');
  return response.json();
};
try {
  const db = await mf.getD1Database('DB');
  for (const m of readMigrations()) for (const sql of m.sql.replace(/^[ \t]*--.*$/gm, '').split(';').map(s => s.trim()).filter(Boolean)) await db.prepare(sql).run();
  const challenge = await request('/api/auth/challenge', { address: account.address, chainId: 1 });
  await request('/api/auth/verify', { message: challenge.message, signature: await account.signMessage({ message: challenge.message }) });
  assert.equal((await request('/api/session')).data.communityAvailable, false);
  const inspector = await mf.getInspectorURL(), base = new URL(inspector);
  base.protocol = inspector.protocol === 'wss:' ? 'https:' : 'http:';
  const targets = await (await fetch(new URL('/json/list', base))).json();
  socket = new WebSocket(targets[0].webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const waiting = new Map();
  socket.onmessage = event => { const m = JSON.parse(event.data), pending = waiting.get(m.id); if (pending) { waiting.delete(m.id); m.error ? pending.reject(new Error(JSON.stringify(m.error))) : pending.resolve(m.result); } };
  const send = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; waiting.set(n, { resolve, reject }); socket.send(JSON.stringify({ id: n, method, params })); });
  await send('Profiler.enable');
  await send('Profiler.setSamplingInterval', { interval: 100 });
  report.nativeBase64 = await request('/__fixture', { kind: 'platform' });
  const measure = async (label, path, { runs = 12, concurrency = 1, body, headers, status = 200, warm = true } = {}) => {
    if (warm) for (let i = 0; i < 3; i++) await request(path, body, headers, status);
    const active = [], program = [], wall = [], functions = new Map();
    let sampledAppStackRuns = 0;
    for (let i = 0; i < runs; i++) {
      await send('Profiler.start');
      const start = performance.now();
      const result = await Promise.all(Array.from({ length: concurrency }, () => request(path, typeof body === 'function' ? body(i) : body, headers, status)));
      wall.push(performance.now() - start);
      const { profile } = await send('Profiler.stop');
      const names = new Map(profile.nodes.map(n => [n.id, n.callFrame]));
      // A short/native-heavy request can have no application JS frame sampled.
      // Keep it rather than selecting only slow requests. The first service
      // case establishes the inspector target; report per-case stack coverage.
      if (profile.nodes.some(n => n.callFrame.url === 'script-0.mjs')) sampledAppStackRuns++;
      let a = 0, p = 0;
      for (let j = 0; j < (profile.samples ?? []).length; j++) {
        const delta = profile.timeDeltas[j] ?? 0, frame = names.get(profile.samples[j]);
        if (frame.functionName === '(idle)') continue;
        if (frame.functionName === '(program)') { p += delta; continue; }
        a += delta;
        const name = `${frame.functionName || '(anonymous)'} ${frame.url}:${frame.lineNumber + 1}`;
        functions.set(name, (functions.get(name) ?? 0) + delta);
      }
      active.push(a / 1000); program.push(p / 1000);
      await writeFile(`${out}/${label}-${i}.cpuprofile`, JSON.stringify(profile));
      if (label.includes('guide-step')) assert.ok(result[0].data.completedPages >= (i + 1) * 2);
    }
    if (label === 'service-50') assert.ok(sampledAppStackRuns > 0, 'Inspector target must include the actual application isolate');
    const entry = { label, path, status, runs, concurrency, sampledAppStackRuns, sampledActiveJsGcMsPerBatch: summary(active),
      sampledNonIdleIncludingProgramMsPerBatch: summary(active.map((v, i) => v + program[i])),
      wallMsPerBatch: summary(wall), totalSampledActiveJsGcMsPerRequest: active.reduce((a, b) => a + b, 0) / (runs * concurrency),
      topFunctionsMsPerRequest: [...functions].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, micros]) => ({ name, ms: micros / (runs * concurrency * 1000) })) };
    report.cases.push(entry);
    await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ label, cpuSampleMs: entry.sampledActiveJsGcMsPerBatch, nonIdleMs: entry.sampledNonIdleIncludingProgramMsPerBatch, concurrency }));
  };
  const route = '/api/licenses/messaging/broadcast/community';
  await request('/__fixture', { kind: 'jobs', count: 50 });
  await measure('service-50', '/__service/community');
  await measure('bff-50', route, { headers: { 'x-profile-review': '1' } });
  await measure('disabled-50', route, { status: 503 });
  await measure('disabled-cold-50', route, { status: 503, headers: { 'x-profile-cold': '1' }, runs: 6, warm: false });
  await request('/__fixture', { kind: 'jobs', count: 2048, foreign: 2048 });
  await measure('bff-max-history', route, { headers: { 'x-profile-review': '1' } });
  await measure('bff-max-concurrency4', route, { headers: { 'x-profile-review': '1' }, concurrency: 4, runs: 6 });
  await measure('summary-max-history', route + '/summary', { headers: { 'x-profile-review': '1' } });
  await measure('disabled-max-history', route, { status: 503 });
  await measure('session-disabled-max-history', '/api/session');
  // Re-create expired reviews before every measured request: expiry does writes.
  for (let i = 0; i < 3; i++) {
    await request('/__fixture', { kind: 'jobs', count: 50, reviews: 50, expired: true });
    await measure('expired-50-' + i, route, { headers: { 'x-profile-review': '1' }, runs: 1, warm: false });
  }
  await request('/__fixture', { kind: 'knowledge', history: 1 });
  await measure('knowledge-one', '/api/settings/luna/knowledge');
  report.knowledgeBoundary = await request('/__fixture', { kind: 'knowledge', history: 50 });
  await measure('knowledge-max-history', '/api/settings/luna/knowledge', { runs: 6 });
  await measure('knowledge-max-concurrency4', '/api/settings/luna/knowledge', { runs: 3, concurrency: 4 });
  await request('/__fixture', { kind: 'knowledge', history: 0 });
  await request('/__fixture', { kind: 'messages', count: 99, chars: 5000 });
  await measure('preview-max-complete-history', '/__service/preview', { runs: 6 });
  await request('/__fixture', { kind: 'messages', count: 100, chars: 5000 });
  await measure('preview-incomplete-history', '/__service/preview', { runs: 6 });
  const guide = await request('/__fixture', { kind: 'guide', id: variant });
  await measure('guide-step-240k', '/api/settings/luna/knowledge/guides/' + guide.id + '/step', { body: {}, runs: 20, warm: false });
  await measure('guide-list-240k', '/api/settings/luna/knowledge/guides');
  report.tenantBoundary = await request('/__fixture', { kind: 'tenants', count: 10000 });
  assert.equal(report.tenantBoundary.tenants, 10000);
  await measure('disabled-cold-10000-tenants', route, { status: 503, headers: { 'x-profile-cold': '1' }, runs: 2, warm: false });
  await measure('session-warm-10000-tenants', '/api/session');
  await measure('session-concurrency4-10000-tenants', '/api/session', { concurrency: 4, runs: 3 });
} finally {
  socket?.close();
  await mf.dispose();
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
}
