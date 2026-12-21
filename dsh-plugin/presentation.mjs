import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function readLocalHostToken() {
  const dir = process.env.PARTNERDECK_HOME || process.env.PARTNERDECK_DIR || path.join(os.homedir(), '.partnerdeck');
  let fd;
  try {
    fd = fs.openSync(path.join(dir, 'token.txt'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const file = fs.fstatSync(fd);
    if (!file.isFile() || file.size > 258) return '';
    if (process.platform !== 'win32' && (file.mode & 0o077 || file.uid !== process.getuid())) return '';
    const token = fs.readFileSync(fd, 'utf8').trim();
    return /^[A-Za-z0-9._~-]{20,256}$/.test(token) ? token : '';
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function redactText(value, secrets = []) {
  let text = String(value ?? '');
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, '[已隐藏]');
  return text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .replace(/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/g, '[已隐藏]')
    .replace(/(?:partnerdeck:\/\/pair\?\S+|(?:Bearer|Basic)\s+[\w+/=.~-]+|(?:sk-|ghp_|github_pat_)[\w-]{8,}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/gi, '[已隐藏]')
    .replace(/((?:api[-_ ]?key|token|password|passwd|secret|authorization|cookie|密钥|令牌|密码)["']?\s*[:=：]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[已隐藏]');
}
