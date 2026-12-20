import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { HYPERDRIVE_ID: id, BOOKING_TOKEN: token } = process.env;
if (!id || !/^[a-f0-9]{32}$/i.test(id) || /^0+$/.test(id)) throw Error('Set a valid demo HYPERDRIVE_ID');
const keepSecret = process.argv.includes('--keep-secret');
if (!keepSecret && (!token || !/^[a-f0-9]{64}$/i.test(token))) throw Error('Set BOOKING_TOKEN to a random 32-byte hex value');
const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
if (config.name !== 'ng-labs-booking-api' || config.routes || config.route || !config.workers_dev)
  throw Error('Refusing a non-demo deployment');
config.hyperdrive[0].id = id;
const tmp = mkdtempSync(join(tmpdir(), 'booking-secret-'));
const secrets = join(tmp, 'secrets.json');
const file = 'wrangler.live.json';
try {
  if (!keepSecret) writeFileSync(secrets, JSON.stringify({BOOKING_TOKEN:token}), {mode:0o600});
  writeFileSync(file, JSON.stringify(config), {flag:'wx'});
  try {
    const args = ['deploy', '--config', file];
    if (!keepSecret) args.push('--secrets-file', secrets);
    if (process.argv.includes('--dry-run')) args.push('--dry-run');
    execFileSync('node_modules/.bin/wrangler', args, {stdio:'inherit'});
  } finally { rmSync(file, {force:true}); }
} finally { rmSync(tmp, {recursive:true,force:true}); }
