// Build: node build_public_bundle.mjs [--git-ref HEAD] [--out-dir directory]
// Verify: node build_public_bundle.mjs --verify-dir directory [--git-ref source-commit]
// A supplied verification ref anchors the hashes to a trusted source checkout.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, parse, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, TextDecoder } from 'node:util';

const INVOICE = 'tracks/bounties/qday_aevum_invoice';
const DEPLOY = 'tracks/bounties/qday_aevum_deploy';
const ROOTS = [INVOICE, DEPLOY];
const MANIFEST = 'bundle_manifest.json';
const GIT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const PATH_SEGMENT = /^(?!\.{1,2}$)(?!.*\.$)[.A-Za-z0-9_-]+$/;
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const CREDENTIAL_KEY = /^(?:(?:access|auth|bearer|refresh|github|api|session|id)?token|secret(?:key)?|(?:client|aws)secret|(?:api|private|signing)key|password|passwd|mnemonic|seedphrase)$/i;
const CHECKS = [
  ['hex64', /(?<![a-f0-9])[a-f0-9]{64}(?![a-f0-9])/i],
  ['PEM', /-----BEGIN [A-Z0-9 ]*(?:KEY|CERTIFICATE|PKCS7|PKCS12)-----/i],
  ['credential token', /\b(?:gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|sk-[a-z0-9_-]{20,}|xox[baprs]-[a-z0-9-]{10,}|AKIA[A-Z0-9]{16}|ASIA[A-Z0-9]{16}|AIza[\w-]{35}|eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+|Bearer\s+[a-z0-9._~+/=-]{16,})\b/i],
  ['credential assignment', /\b(?:token|secret|api[_-]?key|private[_-]?key|(?:bearer|access|refresh)[_-]?token|client[_-]?secret|password|passwd|mnemonic|seed[_-]?phrase)["']?\s*[:=]\s*["'`][^\s"'`][^"'`\r\n]*["'`]/i],
  ['dotenv', new RegExp('\\.' + 'env(?:\\b|_)|\\b(?:import|require)\\s*\\(?["\']dotenv["\']', 'i')],
  ['workspace path', /[a-z]:[\\/]+(?:Users|work)[\\/]|(?<![\w/])\/(?:home|mnt|Users|workspace|workspaces)\/[^/\s]|(?:\.t3|\.emgm3|\.beat-browser)[\\/]|worktrees[\\/]+[^\\/\s]+[\\/]+t3-/i],
  ['internal host', /\b(?:[\w-]+\.(?:internal|corp|lan|intranet|local)(?![\w.-])|[a-z]{2}-vps-[a-z]{2}|hk-[a-z]{4}|(?:localhost|127\.0\.0\.1):(?:18899|18900|18901))\b/i],
  ['external CDN', /(?:\b(?:cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|unpkg\.com|cdn\.tailwindcss\.com|code\.jquery\.com|fonts\.(?:googleapis|gstatic)\.com)\b|<(?:script|link|iframe|img|source|audio|video)\b[^>]*\b(?:src|srcset|href)\s*=\s*["']?\s*(?:https?:)?\/\/|(?:\bimport\s*\(\s*|\bfrom\s+|\bimport\s+)["'](?:https?:)?\/\/|(?:@import\s+|\burl\(\s*)["']?(?:https?:)?\/\/)/i],
];

const sha256 = value => createHash('sha256').update(value).digest('hex');
const asJson = value => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const issue = (path, category) => new Error(`${category}: ${path}`);
const decode = (bytes, path) => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw issue(path, 'Invalid UTF-8');
  }
};

function scanText(text, path) {
  for (const [category, pattern] of CHECKS) if (pattern.test(text)) throw issue(path, category);
}

function scanMarkdownLinks(text, path) {
  const links = /(?:\]\(\s*|^ {0,3}\[[^\]\r\n]+\]:\s*)(?:<([^>\r\n]+)>|([^\s)]+))|<[^>\r\n]+\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gim;
  for (const [, angle, bare, doubleQuoted, singleQuoted, unquoted] of text.matchAll(links)) {
    const target = (angle ?? bare ?? doubleQuoted ?? singleQuoted ?? unquoted).split(/[?#]/, 1)[0];
    const decoded = target.replace(/%(?:2e|2f|5c)/gi, decodeURIComponent).replaceAll('\\', '/');
    if (/^file:/i.test(decoded)) throw issue(path, 'Local file link');
    if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(decoded)) continue;
    const resolved = posix.normalize(posix.join(posix.dirname(path), decoded));
    if (resolved === '..' || resolved.startsWith('../')) throw issue(path, 'Link escapes bundle root');
  }
}

function parseJson(text, path) {
  try {
    return JSON.parse(text);
  } catch {
    throw issue(path, 'Invalid JSON');
  }
}

export function scanPublicFile(path, bytes) {
  const text = decode(bytes, path);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) throw issue(path, 'Unexpected control byte');
  if (path.endsWith('.json')) {
    parseJson(text, path);
    const objects = [];
    let credentialKey = false;
    // Validate grammar first, then walk raw tokens before JSON.parse can collapse duplicate members.
    for (const [token, quoted, colon] of text.matchAll(/("(?:[^"\\]|\\.)*")\s*(:)?|[{}]/gs)) {
      if (token === '{') objects.push(new Set());
      else if (token === '}') objects.pop();
      else {
        const decoded = JSON.parse(quoted);
        if (colon) {
          const keys = objects.at(-1);
          if (keys.has(decoded)) throw issue(path, 'Duplicate JSON key');
          keys.add(decoded);
          credentialKey ||= CREDENTIAL_KEY.test(decoded.replace(/[^a-z0-9]/gi, ''));
        }
        scanText(decoded, path);
      }
    }
    if (credentialKey) throw issue(path, 'JSON credential key');
  }
  scanText(text, path);
  if (path.endsWith('.md')) scanMarkdownLinks(text, path);
}

function assertPublicPath(path, directory = false) {
  if (path.split('/').some(part => !PATH_SEGMENT.test(part) || DEVICE_NAME.test(part))) {
    throw new Error('Unsafe bundle path');
  }
  // Use a generic label until the path itself has passed the credential scan.
  scanText(path, 'bundle path');
  if (directory && ROOTS.some(root => root === path || root.startsWith(`${path}/`) || path.startsWith(`${root}/`))) return;
  const invoiceName = path.slice(INVOICE.length + 1);
  const deployName = path.slice(DEPLOY.length + 1);
  const invoiceFile = /^(?:Dockerfile|LICENSE|README\.md|package\.json|contracts\/.+\.sol|docs\/.+\.md|scripts\/.+\.py|src\/.+\.(?:mjs|js)|public\/.+\.(?:html|css|mjs|js)|test\/(?:.+\.test\.mjs|test_.+\.py))$/;
  const deployFile = /^(?:\.dockerignore|Dockerfile|LICENSE|THIRD_PARTY_LICENSES\.md|walletBridge\.mjs|build_public_bundle\.mjs|test\/.+\.test\.mjs)$/;
  if ((!directory && path.startsWith(`${INVOICE}/`) && invoiceFile.test(invoiceName)) ||
      (!directory && path.startsWith(`${DEPLOY}/`) && deployFile.test(deployName))) return;
  throw issue(path, 'Path outside approved bundle sources');
}

function git(cwd, args, failure) {
  try {
    return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
  } catch {
    throw new Error(failure);
  }
}

function sourceTree(cwd, gitRef) {
  const root = checkedDirectory(git(cwd, ['rev-parse', '--show-toplevel'], 'Git worktree required').toString('utf8').trim());
  const commit = git(root, ['rev-parse', '--verify', '--end-of-options', `${gitRef}^{commit}`], 'Invalid source Git ref')
    .toString('ascii').trim();
  const tree = git(root, ['ls-tree', '-r', '-z', '--full-tree', commit, '--', ...ROOTS], 'Unable to list source Git tree');
  const paths = decode(tree, 'Git tree').split('\0').filter(Boolean).map(entry => {
    const tab = entry.indexOf('\t');
    const path = entry.slice(tab + 1);
    assertPublicPath(path);
    if (!/^100(?:644|755) blob [a-f0-9]+$/.test(entry.slice(0, tab))) throw issue(path, 'Git entry is not a regular blob');
    return path;
  }).sort();
  assertPaths(paths);
  const entries = paths.map(path => {
    const bytes = git(root, ['show', '--no-textconv', '--no-ext-diff', `${commit}:${path}`], 'Unable to read source Git blob');
    scanPublicFile(path, bytes);
    return { path, bytes };
  });
  return { root, commit, entries };
}

function assertPaths(paths) {
  if (!paths.length) throw new Error('Bundle has no public files');
  const seen = new Map();
  for (const path of paths) {
    let prefix = path;
    while (prefix !== '.') {
      const folded = prefix.toLowerCase();
      if (seen.has(folded) && seen.get(folded) !== prefix) throw issue(path, 'Case-colliding bundle path');
      seen.set(folded, prefix);
      prefix = prefix.includes('/') ? prefix.slice(0, prefix.lastIndexOf('/')) : '.';
    }
  }
}

function manifestBytes(commit, entries) {
  const body = {
    version: 1,
    source_commit: commit,
    files: entries.map(({ path, bytes }) => ({ path, size: bytes.length, sha256: sha256(bytes) })),
  };
  return asJson({ ...body, manifest_sha256: sha256(asJson(body)) });
}

function checkedDirectory(path, allowMissing = false) {
  const absolute = resolve(path);
  const { root } = parse(absolute);
  const parts = absolute.slice(root.length).split(sep).filter(Boolean);
  let current = realpathSync.native(root);
  for (const [index, part] of parts.entries()) {
    const next = join(current, part);
    try {
      if (!lstatSync(next).isDirectory()) throw new Error('Bundle path requires real directories');
    } catch (error) {
      if (allowMissing && error.code === 'ENOENT') return join(current, ...parts.slice(index));
      throw error;
    }
    current = realpathSync.native(next);
  }
  return current;
}

function assertOutside(root, directory) {
  const subpath = relative(root, directory);
  if (!subpath || (!isAbsolute(subpath) && subpath !== '..' && !subpath.startsWith(`..${sep}`))) {
    throw new Error('Bundle output must be outside the source worktree');
  }
}

function listBundleFiles(directory, prefix = '') {
  const files = [];
  for (const name of readdirSync(join(directory, prefix)).sort()) {
    const path = prefix ? `${prefix}/${name}` : name;
    const stat = lstatSync(join(directory, path));
    if (path === MANIFEST) {
      if (!stat.isFile()) throw issue(path, 'Manifest must be a regular file');
    } else if (stat.isDirectory()) {
      assertPublicPath(path, true);
      const children = listBundleFiles(directory, path);
      if (!children.length) throw issue(path, 'Unexpected empty directory');
      files.push(...children);
    } else {
      assertPublicPath(path);
      if (!stat.isFile()) throw issue(path, 'Bundle entry is not a regular file');
      files.push(path);
    }
  }
  return files;
}

export function verifyPublicBundle(dir, { cwd = process.cwd(), gitRef } = {}) {
  const directory = checkedDirectory(dir);
  const paths = listBundleFiles(directory).sort();
  assertPaths(paths);
  const raw = readFileSync(join(directory, MANIFEST));
  const { source_commit: commit } = parseJson(decode(raw, MANIFEST), MANIFEST) ?? {};
  if (typeof commit !== 'string' || !GIT_ID.test(commit)) throw issue(MANIFEST, 'Invalid source commit');
  const entries = paths.map(path => {
    const bytes = readFileSync(join(directory, path));
    scanPublicFile(path, bytes);
    return { path, bytes };
  });
  if (!raw.equals(manifestBytes(commit, entries))) throw issue(MANIFEST, 'Manifest or bundle contents changed');
  if (gitRef !== undefined) {
    const source = sourceTree(cwd, gitRef);
    if (!raw.equals(manifestBytes(source.commit, source.entries))) throw issue(MANIFEST, 'Git source differs from bundle');
  }
  return { directory, manifest: JSON.parse(raw) };
}

export function buildPublicBundle({ cwd = process.cwd(), gitRef = 'HEAD', outDir } = {}) {
  const { root, commit, entries } = sourceTree(cwd, gitRef);
  const destination = checkedDirectory(outDir ?? realpathSync.native(tmpdir()), outDir !== undefined);
  assertOutside(root, destination);
  const explicit = outDir !== undefined;
  const parent = explicit ? dirname(destination) : destination;
  const existing = explicit ? lstatSync(destination, { throwIfNoEntry: false }) : undefined;
  if (existing && (!existing.isDirectory() || readdirSync(destination).length)) {
    throw new Error('Bundle output directory must be empty');
  }
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, explicit ? '.qday-aevum-stage-' : 'qday-aevum-'));
  try {
    for (const { path, bytes } of entries) {
      const target = join(staging, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { flag: 'wx' });
    }
    const manifest = manifestBytes(commit, entries);
    writeFileSync(join(staging, MANIFEST), manifest, { flag: 'wx' });
    const verified = verifyPublicBundle(staging);
    if (!manifest.equals(asJson(verified.manifest))) throw issue(MANIFEST, 'Post-copy digest changed');
    if (!explicit) return verified;
    if (existing) rmdirSync(destination);
    renameSync(staging, destination);
    return { ...verified, directory: destination };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: {
      'out-dir': { type: 'string' }, 'git-ref': { type: 'string' }, 'verify-dir': { type: 'string' },
    } });
    if (values['out-dir'] !== undefined && values['verify-dir'] !== undefined) {
      throw new Error('Choose either --out-dir or --verify-dir');
    }
    const gitRef = values['git-ref'];
    const result = values['verify-dir'] === undefined
      ? buildPublicBundle({ gitRef, outDir: values['out-dir'] })
      : verifyPublicBundle(values['verify-dir'], { gitRef });
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error.code ? `Bundle operation failed (${error.code})` : error.message);
    process.exitCode = 1;
  }
}
