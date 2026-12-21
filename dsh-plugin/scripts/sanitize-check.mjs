// Pre-pack privacy scan. Fails the pack if source/docs/tests contain
// personal identifiers or key material. Generic patterns only: specific
// names to block can be supplied at pack time via SANITIZE_DENYLIST
// (comma-separated) without storing them in the repository.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targets = [
  'index.mjs', 'chat.mjs', 'page.mjs', 'presentation.mjs', 'README.md', 'package.json', 'cordis.patch.yml',
  'locale', 'test', 'scripts',
];
const allowedIps = new Set([
  '0.0.0.0', '127.0.0.1',
]);
const allowedUsers = new Set(['user', 'me', 'you', 'username', 'example']);
const patterns = [
  // Header alone in a serializer template is not key material; require an
  // actual base64 body after it.
  ['private key material', new RegExp('BEGIN (?:OPENSSH|RSA|EC|DSA) ' + 'PRIVATE KEY-----\\s*[A-Za-z0-9+/=]{40,}')],
  ['public key material', /\bssh-(?:ed25519|rsa)\s+AAAA[A-Za-z0-9+/=]{30,}/],
  ['email address', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
  ['machine hostname', /\b(?:LAPTOP|DESKTOP)-[A-Z0-9]{5,}\b/],
  ['long token assignment', /\b(?:token|secret|password)\s*[:=]\s*['"][A-Za-z0-9_-]{20,}['"]/i],
];
const denylist = (process.env.SANITIZE_DENYLIST || '')
  .split(',').map((s) => s.trim()).filter(Boolean);

function filesUnder(target) {
  const full = path.join(root, target);
  if (!fs.existsSync(full)) return [];
  if (fs.statSync(full).isFile()) return [full];
  return fs.readdirSync(full, { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(target, entry.name);
    return entry.isDirectory() ? filesUnder(child) : [path.join(root, child)];
  });
}

const hits = [];
for (const file of targets.flatMap(filesUnder)) {
  if (file === fileURLToPath(import.meta.url)) continue;
  const rel = path.relative(root, file);
  const text = fs.readFileSync(file, 'utf8');
  if (patterns[0][1].test(text)) hits.push(`${rel} private key material`);
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const report = (kind) => hits.push(`${rel}:${index + 1} ${kind}`);
    for (const [kind, pattern] of patterns) if (pattern.test(line)) report(kind);
    for (const word of denylist) if (line.includes(word)) report('denylisted identifier');
    for (const match of line.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) {
      if (!allowedIps.has(match[0])) report(`non-example IP ${match[0]}`);
    }
    for (const match of line.matchAll(/(?:\/Users\/|C:\\Users\\)([A-Za-z0-9._-]+)/g)) {
      if (!allowedUsers.has(match[1].toLowerCase())) report('personal home path');
    }
  });
}

if (hits.length) {
  console.error(`sanitize-check FAILED (${hits.length} hit(s)):\n${hits.join('\n')}`);
  process.exit(1);
}
console.log('sanitize-check OK: no personal identifiers or key material found');
