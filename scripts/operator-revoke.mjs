#!/usr/bin/env node
import { open } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const DEFAULT_URL = 'https://manage.unetworknodes.io';
const DEFAULT_TOKEN_FILE = '/home/box/.secrets/nodehub-operator-revoke-token';
const REASONS = new Set(['TEST_LEAD', 'REFUND', 'FRAUD', 'ADMIN']);

export async function operatorRevoke(args, { env = process.env, fetchImpl = fetch } = {}) {
  const values = {};
  const options = new Set(['--lead', '--license', '--reason', '--idempotency-key', '--base-url']);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--execute') {
      if (values.execute) throw new Error('Duplicate --execute');
      values.execute = true;
    } else if (options.has(arg)) {
      if (Object.hasOwn(values, arg) || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`Invalid ${arg}`);
      values[arg] = args[++i];
    } else throw new Error('Unknown argument');
  }
  if (Boolean(values['--lead']) === Boolean(values['--license'])) throw new Error('Specify exactly one of --lead or --license');
  if (!REASONS.has(values['--reason'])) throw new Error('Invalid or missing --reason');
  if (values['--idempotency-key'] && !/^[A-Za-z0-9_-]{16,128}$/.test(values['--idempotency-key'])) throw new Error('Invalid idempotency key');
  const base = new URL(values['--base-url'] ?? DEFAULT_URL);
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || base.pathname !== '/') throw new Error('Invalid base URL');
  if (base.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) throw new Error('HTTP is only allowed for loopback');
  const file = await open(env.NODEHUB_OPERATOR_TOKEN_FILE ?? DEFAULT_TOKEN_FILE, 'r');
  let token;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || (stat.mode & 0o177) !== 0) throw new Error('Token file permissions must be 0600 or stricter');
    token = (await file.readFile('utf8')).trim();
  } finally { await file.close(); }
  if (!token || /\s/.test(token)) throw new Error('Invalid token file');
  const body = {
    ...(values['--lead'] ? { leadId: values['--lead'] } : { licenseId: values['--license'] }),
    reason: values['--reason'],
    dryRun: !values.execute,
    ...(values.execute ? { execute: true } : {}),
    ...(values['--idempotency-key'] ? { idempotencyKey: values['--idempotency-key'] } : {}),
  };
  const response = await fetchImpl(new URL('/api/operator/license-pass/revoke', base), {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body), redirect: 'manual',
  });
  const result = await response.json();
  if (JSON.stringify(result).includes(token)) throw new Error('Unsafe response');
  return { ok: response.ok, result };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { ok, result } = await operatorRevoke(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!ok) process.exitCode = 1;
  } catch {
    // Do not print errors from fetch or the filesystem: they can contain sensitive input.
    process.stderr.write('Operator revoke request failed; check arguments, token file permissions, and endpoint.\n');
    process.exitCode = 1;
  }
}
