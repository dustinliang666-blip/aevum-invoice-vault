import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPublicBundle, scanPublicFile, verifyPublicBundle } from '../build_public_bundle.mjs';
import {
  CHAIN_ID, CHAIN_ID_HEX, CHAIN_NAME, DEFAULT_RPC_URL, DEFAULT_EXPLORER_URL, NATIVE_CURRENCY, TUSD8_CONTRACT,
  TUSD8_DECIMALS, ensureAevumChain, encodeTusd8TransferCalldata, sendTusd8InvoicePayment,
} from '../walletBridge.mjs';

const FROM = `0x${'12'.repeat(20)}`;
const TO = `0x${'aB'.repeat(20)}`;
const CUSTOM_TOKEN_ADDRESS = `0x${'89'.repeat(20)}`;
const ZERO = `0x${'0'.repeat(40)}`;
const HASH = `0x${'Af'.repeat(32)}`;
const ERC20_SELECTOR = '0xa9059cbb';
const RECIPIENT_WORD = '000000000000000000000000' + 'ab'.repeat(20);
const SWITCH = { method: 'wallet_switchEthereumChain', params: [{ chainId: '0xabe5' }] };
const CHAIN_QUERY = { method: 'eth_chainId' };
const ADD = { method: 'wallet_addEthereumChain', params: [{
  chainId: '0xabe5', chainName: 'QDay Aevum Testnet',
  nativeCurrency: { name: 'tQDAY', symbol: 'tQDAY', decimals: 18 },
  rpcUrls: ['https://rpc-test.qday.info'], blockExplorerUrls: ['https://explorer-test.qday.info'],
}] };
const walletError = code => Object.assign(new Error('Mock wallet rejected request'), { code });

function mockWallet(t, ...steps) {
  let index = 0;
  t.after(() => assert.equal(index, steps.length, 'all expected wallet calls were made'));
  return {
    async request(query) {
      assert.ok(index < steps.length, `Unexpected wallet method: ${query.method}`);
      const [expected, result] = steps[index++];
      assert.deepEqual(query, expected);
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

function expectedCalldata(amountHex) {
  return `${ERC20_SELECTOR}${RECIPIENT_WORD}${'0'.repeat(64 - amountHex.length)}${amountHex}`;
}

const transfer = (token, calldata) => ({
  method: 'eth_sendTransaction', params: [{ from: FROM, to: token, data: calldata, value: '0x0' }],
});

test('wallet exposes the verified QDay chain, currency, and contract constants', () => {
  assert.equal(CHAIN_ID, 44005);
  assert.equal(CHAIN_ID_HEX, '0xabe5');
  assert.equal(CHAIN_NAME, 'QDay Aevum Testnet');
  assert.equal(DEFAULT_RPC_URL, 'https://rpc-test.qday.info');
  assert.equal(DEFAULT_EXPLORER_URL, 'https://explorer-test.qday.info');
  assert.deepEqual(NATIVE_CURRENCY, { name: 'tQDAY', symbol: 'tQDAY', decimals: 18 });
  assert.equal(TUSD8_CONTRACT, '0x456569838f1d43009A91ebA4263147Afd7233483');
  assert.equal(TUSD8_DECIMALS, 6);
});

test('chain already active is accepted case-insensitively without switching', async t => {
  const provider = mockWallet(t, [CHAIN_QUERY, '0xABE5']);
  assert.equal(await ensureAevumChain(provider), 44005);
});

test('wallet switches to QDay and verifies the resulting active chain', async t => {
  const provider = mockWallet(t, [CHAIN_QUERY, '0x1'], [SWITCH, null], [CHAIN_QUERY, '0xabe5']);
  assert.equal(await ensureAevumChain(provider), 44005);
});

test('wallet error 4902 adds the exact QDay config, switches again and verifies', async t => {
  const provider = mockWallet(t, [CHAIN_QUERY, '0x1'], [SWITCH, walletError(4902)], [ADD, null], [SWITCH, null], [CHAIN_QUERY, '0xabe5']);
  assert.equal(await ensureAevumChain(provider), 44005);
});

test('a missing chain or nested unknown-chain response leads to adding QDay', async t => {
  const missing = Object.assign(new Error('Mock wallet has no current chain'), { data: { originalError: { code: '4902' } } });
  for (const initial of [null, missing]) {
    const provider = mockWallet(t, [CHAIN_QUERY, initial], [ADD, null], [SWITCH, null], [CHAIN_QUERY, '0xabe5']);
    assert.equal(await ensureAevumChain(provider), 44005);
  }
});

test('switch rejection 4001 preserves the wallet error and makes no add request', async t => {
  const error = walletError(4001);
  const provider = mockWallet(t, [CHAIN_QUERY, '0x1'], [SWITCH, error]);
  await assert.rejects(ensureAevumChain(provider), cause => cause === error);
});

test('a rejected add and a wrong active chain both fail before payment', async t => {
  const input = { from: FROM, to: TO, amountMicro: 1n };
  const rejected = walletError(4001);
  const add = mockWallet(t, [CHAIN_QUERY, '0x1'], [SWITCH, walletError(4902)], [ADD, rejected]);
  await assert.rejects(sendTusd8InvoicePayment(add, input), cause => cause === rejected);
  const wrong = mockWallet(t, [CHAIN_QUERY, '0x1'], [SWITCH, null], [CHAIN_QUERY, '0x1']);
  await assert.rejects(sendTusd8InvoicePayment(wrong, input), /did not activate QDay/);
});

test('the initial provider error is preserved and an unavailable provider is rejected', async t => {
  const error = walletError(4900);
  await assert.rejects(ensureAevumChain(mockWallet(t, [CHAIN_QUERY, error])), cause => cause === error);
  await assert.rejects(ensureAevumChain({}), /EIP-1193/);
});

test('browser bridge uses the injected provider when the argument is omitted', async t => {
  const provider = mockWallet(t, [CHAIN_QUERY, '0xabe5'], [CHAIN_QUERY, '0xabe5'], [transfer(TUSD8_CONTRACT, expectedCalldata('1')), HASH]);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { ethereum: provider } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  });
  assert.equal(await ensureAevumChain(), 44005);
  assert.equal((await sendTusd8InvoicePayment(undefined, { from: FROM, to: TO, amountMicro: 1n })).txHash, HASH);
});

test('ERC-20 calldata exactly encodes 125.450000 tUSD8 in 68 bytes', () => {
  const calldata = encodeTusd8TransferCalldata(TO, 125_450_000n);
  assert.equal(calldata, expectedCalldata('77a3710'));
  assert.equal((calldata.length - 2) / 2, 68);
});

test('ERC-20 calldata exactly encodes a six-decimal amount above the safe integer limit', () => {
  assert.equal(encodeTusd8TransferCalldata(TO, 9_007_199_254_740_993n), expectedCalldata('20000000000001'));
});

test('uint256 max fits and the zero address encodes as a zero ABI word', () => {
  assert.equal(encodeTusd8TransferCalldata(ZERO, (2n ** 256n) - 1n), `${ERC20_SELECTOR}${'0'.repeat(64)}${'f'.repeat(64)}`);
});

test('encoder rejects a non-strict address and non-BigInt input', () => {
  for (const address of [null, 'abc', `${TO}0`, `${TO}\n`, `0X${TO.slice(2)}`, `0xz${TO.slice(3)}`]) {
    assert.throws(() => encodeTusd8TransferCalldata(address, 1n), /recipient address/);
  }
  for (const amount of [1, '1', null]) assert.throws(() => encodeTusd8TransferCalldata(TO, amount), /BigInt/);
});

test('encoder rejects zero, negative and overflowing uint256 amounts', () => {
  for (const amount of [0n, -1n, 2n ** 256n]) assert.throws(() => encodeTusd8TransferCalldata(TO, amount), /positive uint256/);
});

test('payment submits the exact wallet transaction and returns the explorer URL', async t => {
  const calldata = expectedCalldata('f4240');
  const provider = mockWallet(t, [CHAIN_QUERY, '0x1'], [SWITCH, null], [CHAIN_QUERY, '0xabe5'], [transfer(TUSD8_CONTRACT, calldata), HASH]);
  assert.deepEqual(await sendTusd8InvoicePayment(provider, { from: FROM, to: TO, amountMicro: 1_000_000n }), {
    txHash: HASH, chainId: 44005, calldata, explorerTxUrl: `${DEFAULT_EXPLORER_URL}/tx/${HASH}`,
  });
});

test('payment uses a supplied token address and preserves wallet transaction rejection', async t => {
  const rejection = walletError(4001);
  const provider = mockWallet(t, [CHAIN_QUERY, '0xabe5'], [transfer(CUSTOM_TOKEN_ADDRESS, expectedCalldata('2')), rejection]);
  await assert.rejects(sendTusd8InvoicePayment(provider, { from: FROM, to: TO, amountMicro: 2n, tokenAddress: CUSTOM_TOKEN_ADDRESS }), cause => cause === rejection);
});

test('payment rejects zero and invalid addresses without prompting the wallet', async t => {
  const provider = mockWallet(t);
  const valid = { from: FROM, to: TO, amountMicro: 1n };
  for (const override of [{ from: ZERO }, { to: ZERO }, { tokenAddress: ZERO }, { from: null }, { tokenAddress: 'wrong' }, { amountMicro: 0n }]) {
    await assert.rejects(sendTusd8InvoicePayment(provider, { ...valid, ...override }), /address|uint256/);
  }
});

test('payment rejects a malformed provider transaction hash', async t => {
  for (const reply of ['0x00', null, `${HASH}\n`]) {
    const provider = mockWallet(t, [CHAIN_QUERY, '0xabe5'], [transfer(TUSD8_CONTRACT, expectedCalldata('1')), reply]);
    await assert.rejects(sendTusd8InvoicePayment(provider, { from: FROM, to: TO, amountMicro: 1n }), /invalid transaction hash/);
  }
});

const INVOICE = 'tracks/bounties/qday_aevum_invoice';
const DEPLOY = 'tracks/bounties/qday_aevum_deploy';
const PACKAGE = `${INVOICE}/package.json`;
const PAGE = `${INVOICE}/public/index.html`;
const BRIDGE = `${DEPLOY}/walletBridge.mjs`;
const MANIFEST = 'bundle_manifest.json';
const CLI = fileURLToPath(new URL('../build_public_bundle.mjs', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const stableJson = value => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);

function scratch(t) {
  const directory = mkdtempSync(join(realpathSync.native(tmpdir()), 'qday-deploy-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function write(root, path, contents) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents);
}

function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
}

function commit(root, files) {
  for (const [path, contents] of Object.entries(files)) write(root, path, contents);
  git(root, 'add', '--', ...Object.keys(files));
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Update fixture');
  return git(root, 'rev-parse', 'HEAD').toString().trim();
}

function fixture(t, files = {}) {
  const directory = scratch(t);
  const cwd = join(directory, 'repo');
  mkdirSync(cwd);
  git(cwd, 'init', '-q');
  git(cwd, 'config', 'core.autocrlf', 'false');
  const source = { [PACKAGE]: '{"name":"offline-fixture"}\n', [PAGE]: '<html>Demo</html>\n', [BRIDGE]: 'export const demo = true;\n', ...files };
  const ref = commit(cwd, source);
  return { cwd, ref, source, outDir: join(directory, 'bundle'), directory };
}

function cli(cwd, ...args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', windowsHide: true });
  assert.ifError(result.error);
  return result;
}

test('bundle defaults to the OS temp directory and contains only frozen raw Git blobs', t => {
  const { cwd, ref, source } = fixture(t);
  write(cwd, PAGE, '<html>unstaged overwrite</html>\r\n');
  write(cwd, `${INVOICE}/public/temp.html`, 'untracked fixture\n');
  write(cwd, BRIDGE, 'export const demo = false;\n');
  git(cwd, 'add', '--', BRIDGE);
  const result = buildPublicBundle({ cwd });
  t.after(() => rmSync(result.directory, { recursive: true, force: true }));
  assert.match(relative(realpathSync.native(tmpdir()), result.directory), /^qday-aevum-/);
  assert.equal(result.manifest.source_commit, ref);
  assert.deepEqual(result.manifest.files.map(({ path }) => path), Object.keys(source).sort());
  for (const { path, size, sha256 } of result.manifest.files) {
    const bytes = readFileSync(join(result.directory, path));
    assert.deepEqual(bytes, git(cwd, 'show', `${ref}:${path}`));
    assert.equal(size, bytes.length);
    assert.equal(sha256, digest(bytes));
  }
  const { manifest_sha256: manifestHash, ...body } = result.manifest;
  assert.equal(manifestHash, digest(stableJson(body)));
});

test('CLI builds an explicit historical ref and verifies it against the same ref', t => {
  const { cwd, ref, outDir } = fixture(t);
  const current = commit(cwd, { [PAGE]: '<html>Current commit</html>\n' });
  const build = cli(cwd, '--out-dir', outDir, '--git-ref', ref);
  assert.equal(build.status, 0, build.stderr);
  assert.equal(JSON.parse(build.stdout).manifest.source_commit, ref);
  const verify = cli(cwd, '--verify-dir', outDir, '--git-ref', ref);
  assert.equal(verify.status, 0, verify.stderr);
  assert.deepEqual(JSON.parse(verify.stdout), JSON.parse(build.stdout));
  assert.throws(() => verifyPublicBundle(outDir, { cwd, gitRef: current }), /Git source differs/);
});

test('bundle is byte-identical across rebuilds and accepts an empty explicit directory', t => {
  const { cwd, ref, outDir, directory } = fixture(t);
  const second = join(directory, 'second');
  mkdirSync(outDir);
  const first = buildPublicBundle({ cwd, outDir });
  assert.deepEqual(verifyPublicBundle(outDir, { cwd, gitRef: ref }), first);
  buildPublicBundle({ cwd, outDir: second });
  assert.deepEqual(readFileSync(join(outDir, MANIFEST)), readFileSync(join(second, MANIFEST)));
});

test('verification rejects changed file contents and extra approvable paths', t => {
  const { cwd, outDir, source } = fixture(t);
  buildPublicBundle({ cwd, outDir });
  write(outDir, PAGE, '<html>tampered</html>\n');
  const verify = cli(cwd, '--verify-dir', outDir);
  assert.equal(verify.status, 1);
  assert.match(verify.stderr, /bundle contents changed/);
  write(outDir, PAGE, source[PAGE]);
  write(outDir, `${INVOICE}/public/injected.html`, '<html>extra</html>\n');
  assert.throws(() => verifyPublicBundle(outDir), /bundle contents changed/);
});

test('verification rejects a tampered manifest digest, schema, and source commit', t => {
  const { cwd, outDir } = fixture(t);
  const { manifest } = buildPublicBundle({ cwd, outDir });
  write(outDir, MANIFEST, stableJson({ ...manifest, manifest_sha256: '0'.repeat(64) }));
  assert.throws(() => verifyPublicBundle(outDir), /manifest or bundle contents changed/i);
  write(outDir, MANIFEST, stableJson({ ...manifest, undocumented: true }));
  assert.throws(() => verifyPublicBundle(outDir), /manifest or bundle contents changed/i);
  write(outDir, MANIFEST, stableJson({ ...manifest, source_commit: '' }));
  assert.throws(() => verifyPublicBundle(outDir), /invalid source commit/i);
});

test('verification anchored to Git rejects a recomputed manifest for replaced bytes', t => {
  const { cwd, ref, outDir } = fixture(t);
  const { manifest } = buildPublicBundle({ cwd, outDir });
  const replacement = Buffer.from('<html>replaced</html>\n');
  write(outDir, PAGE, replacement);
  const files = manifest.files.map(file => file.path === PAGE
    ? { path: PAGE, size: replacement.length, sha256: digest(replacement) } : file);
  const body = { version: 1, source_commit: ref, files };
  write(outDir, MANIFEST, stableJson({ ...body, manifest_sha256: digest(stableJson(body)) }));
  assert.throws(() => verifyPublicBundle(outDir, { cwd, gitRef: ref }), /Git source differs/);
});

test('hex64, credential tokens and PEM markers fail before creating output', t => {
  const { cwd, outDir } = fixture(t);
  const cases = [
    [`0x${'a'.repeat(64)}`, /hex64/],
    [`gh${'p_'}${'z'.repeat(24)}`, /credential token/],
    [['-----', 'BEGIN ', 'RSA', ' PRIVATE ', 'KEY', '-----'].join(''), /PEM/],
  ];
  for (const [sentinel, category] of cases) {
    commit(cwd, { [PAGE]: `<!-- ${sentinel} -->\n` });
    assert.throws(() => buildPublicBundle({ cwd, outDir }), error => category.test(error.message) && !error.message.includes(sentinel));
    assert.equal(existsSync(outDir), false);
  }
});

test('raw JSON duplicate token and secret keys are rejected even with Unicode escapes', t => {
  const { cwd, outDir } = fixture(t);
  for (const [first, escaped] of [['token', '\\u0074oken'], ['secret', '\\u0073ecret']]) {
    const raw = `{"list":[{"${first}":1,"${escaped}":null}]}`;
    assert.equal(JSON.parse(raw).list[0][first], null);
    commit(cwd, { [PACKAGE]: raw });
    assert.throws(() => buildPublicBundle({ cwd, outDir }), /Duplicate JSON key/);
    assert.equal(existsSync(outDir), false);
  }
});

test('in-memory JSON scan covers credentials, malformed input, and separate object scopes', () => {
  const bytes = text => Buffer.from(text);
  assert.throws(() => scanPublicFile(PACKAGE, bytes('{"api\\u005fkey":null}')), /JSON credential key/);
  assert.throws(() => scanPublicFile(PACKAGE, bytes('{"name":123,}')), /Invalid JSON/);
  assert.throws(() => scanPublicFile(PACKAGE, bytes('{"first":1,"first":2}')), /Duplicate JSON key/);
  assert.doesNotThrow(() => scanPublicFile(PACKAGE, bytes('[{"name":"\\"{ignored}\\""},{"name":"value"}]')));
  assert.throws(() => scanPublicFile(PACKAGE, bytes('{"note":"\\u002fhome\\u002ffixture\\u002frepo"}')), /workspace path/);
});

test('workspace paths, dotenv references and external resources are rejected', t => {
  const { cwd, outDir } = fixture(t);
  const cases = [
    [['Q:', 'Users', 'Example', 'worktrees', 'repo'].join('\\'), /workspace path/],
    [['.', 'env', '.test'].join(''), /dotenv/],
    [['<script src="https:', '', 'assets.example.test/app.js"></script>'].join('/'), /external CDN/],
    [['build', 'service', 'internal'].join('.'), /internal host/],
  ];
  for (const [sentinel, category] of cases) {
    commit(cwd, { [PAGE]: `<!-- ${sentinel} -->\n` });
    assert.throws(() => buildPublicBundle({ cwd, outDir }), error => category.test(error.message) && !error.message.includes(sentinel));
    assert.equal(existsSync(outDir), false);
  }
});

test('Markdown links stay inside the bundle and cannot reference local files', () => {
  const path = `${INVOICE}/README.md`;
  assert.doesNotThrow(() => scanPublicFile(path, Buffer.from('[license](LICENSE)')));
  assert.throws(() => scanPublicFile(path, Buffer.from('[test](./../../../../private.md)')), /Link escapes bundle root/);
  assert.throws(() => scanPublicFile(path, Buffer.from('[test]: ..%2f..%2f..%2f..%2fprivate.md')), /Link escapes bundle root/);
  assert.throws(() => scanPublicFile(path, Buffer.from('<a href="../../../../private.md">test</a>')), /Link escapes bundle root/);
  assert.throws(() => scanPublicFile(path, Buffer.from('[test](file:///private/sample.txt)')), /Local file link/);
});

test('verifier repeats the secret scan and rejects invalid bytes', t => {
  const { cwd, outDir } = fixture(t);
  buildPublicBundle({ cwd, outDir });
  write(outDir, PAGE, 'b'.repeat(64));
  assert.throws(() => verifyPublicBundle(outDir), /hex64/);
  assert.throws(() => scanPublicFile(PAGE, Buffer.from([255])), /Invalid UTF-8/);
  assert.throws(() => scanPublicFile(PAGE, Buffer.from([0])), /control byte/);
});

test('output under the source worktree or in a nonempty directory is rejected', t => {
  const { cwd, outDir } = fixture(t);
  const inside = join(cwd, 'output', 'child');
  assert.throws(() => buildPublicBundle({ cwd, outDir: inside }), /outside the source worktree/);
  assert.equal(existsSync(dirname(inside)), false);
  write(outDir, 'keep.txt', 'keep me');
  assert.throws(() => buildPublicBundle({ cwd, outDir }), /must be empty/);
  assert.deepEqual(readdirSync(outDir), ['keep.txt']);
});

test('output and verification reject followed junctions or directory symlinks', t => {
  const { cwd, outDir, directory } = fixture(t);
  const real = join(directory, 'real');
  const alias = join(directory, 'alias');
  mkdirSync(real);
  symlinkSync(real, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => buildPublicBundle({ cwd, outDir: join(alias, 'new') }), /real directories/);
  assert.deepEqual(readdirSync(real), []);
  buildPublicBundle({ cwd, outDir });
  const link = join(outDir, ...INVOICE.split('/'), 'public', 'injected.html');
  symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => verifyPublicBundle(outDir), /not a regular file/);
});

test('unsupported tracked names and empty verification directories are rejected', t => {
  const { cwd, outDir } = fixture(t, { [`${INVOICE}/notes.txt`]: 'not an approved public file\n' });
  assert.throws(() => buildPublicBundle({ cwd, outDir }), /outside approved bundle sources/);
  assert.equal(existsSync(outDir), false);
  for (const unapproved of [`${INVOICE}/docs/notes.txt`, `${INVOICE}/scripts/helper.sh`, `${INVOICE}/test/helper.py`]) {
    const caseRepo = fixture(t, { [unapproved]: 'blocked\n' });
    assert.throws(() => buildPublicBundle({ cwd: caseRepo.cwd, outDir: caseRepo.outDir }), /outside approved bundle sources/);
  }
  mkdirSync(outDir);
  assert.throws(() => verifyPublicBundle(outDir), /no public files/);
});

test('Phase 2 testnet guide, demo script, and Python tests are included cleanly in public bundles', t => {
  const guidePath = `${INVOICE}/docs/PHASE2_TESTNET_GUIDE.md`;
  const scriptPath = `${INVOICE}/scripts/render_demo_assets.py`;
  const pyTestPath = `${INVOICE}/test/test_demo_assets.py`;
  const { cwd, ref, outDir } = fixture(t, {
    [`${INVOICE}/src/aevum/rpcClient.mjs`]: 'export const ok = true;\n',
    [guidePath]: 'See [rpcClient.mjs](../src/aevum/rpcClient.mjs) and [walletBridge.mjs](../../qday_aevum_deploy/walletBridge.mjs).\n',
    [scriptPath]: 'print("ok")\n',
    [pyTestPath]: 'import unittest\n',
  });
  const built = buildPublicBundle({ cwd, gitRef: ref, outDir });
  const bundledPaths = built.manifest.files.map(entry => entry.path);
  assert.ok(bundledPaths.includes(guidePath));
  assert.ok(bundledPaths.includes(scriptPath));
  assert.ok(bundledPaths.includes(pyTestPath));
  const verified = verifyPublicBundle(outDir, { cwd, gitRef: ref });
  assert.equal(verified.manifest.manifest_sha256, built.manifest.manifest_sha256);
});

test('real-repo HEAD export and verification include PHASE2_TESTNET_GUIDE.md and pass all guards', t => {
  const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
  const guideFile = join(repoRoot, INVOICE, 'docs', 'PHASE2_TESTNET_GUIDE.md');
  if (!existsSync(join(repoRoot, '.git')) || !existsSync(guideFile)) {
    return;
  }
  const outDir = join(scratch(t), 'real-repo-bundle');
  const build = cli(repoRoot, '--git-ref', 'HEAD', '--out-dir', outDir);
  assert.equal(build.status, 0, build.stderr);
  const built = JSON.parse(build.stdout);
  const paths = built.manifest.files.map(entry => entry.path);
  assert.ok(paths.includes(`${INVOICE}/docs/PHASE2_TESTNET_GUIDE.md`));
  assert.ok(paths.includes(`${INVOICE}/scripts/render_demo_assets.py`));
  assert.ok(paths.includes(`${INVOICE}/test/test_demo_assets.py`));
  const verify = cli(repoRoot, '--verify-dir', outDir, '--git-ref', 'HEAD');
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(JSON.parse(verify.stdout).manifest.manifest_sha256, built.manifest.manifest_sha256);
});

test('verification rejects unexpected empty directories and non-file manifests', t => {
  const { cwd, outDir } = fixture(t);
  buildPublicBundle({ cwd, outDir });
  const empty = join(outDir, INVOICE, 'public', 'empty');
  mkdirSync(empty);
  assert.throws(() => verifyPublicBundle(outDir), /Unexpected empty directory/);
  rmSync(empty, { recursive: true });
  rmSync(join(outDir, MANIFEST));
  mkdirSync(join(outDir, MANIFEST));
  assert.throws(() => verifyPublicBundle(outDir), /Manifest must be a regular file/);
});

test('CLI rejects invalid command options, unverifiable paths and invalid refs', t => {
  const { cwd, outDir } = fixture(t);
  const conflict = cli(cwd, '--out-dir', outDir, '--verify-dir', outDir);
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /Choose either/);
  const missing = cli(cwd, '--verify-dir', outDir);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /ENOENT/);
  assert.equal(missing.stderr.includes(`${sep}qday-deploy-test-`), false);
  assert.throws(() => buildPublicBundle({ cwd, gitRef: '--help', outDir }), /Invalid source Git ref/);
});

test('deployment uses a non-root Node 22 Alpine image on port 8788 with a closed default context', () => {
  const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
  assert.match(dockerfile, /^FROM node:22-alpine\r?$/m);
  assert.match(dockerfile, /^USER node\r?$/m);
  assert.match(dockerfile, /^ENV PORT=8788 HOST=0\.0\.0\.0\r?$/m);
  assert.match(dockerfile, /^EXPOSE 8788\r?$/m);
  assert.match(dockerfile, /^CMD \["node", "src\/server\/app\.mjs"\]\r?$/m);
  assert.match(dockerfile, /COPY --from=invoice --chown=node:node \/src \.\/src/);
  assert.match(dockerfile, /COPY --from=invoice --chown=node:node \/public \.\/public/);
  assert.doesNotMatch(dockerfile, /^(?:ADD|RUN|ARG)\b|^COPY\s+\./m);
  scanPublicFile('Dockerfile', Buffer.from(dockerfile));
  const ignore = readFileSync(new URL('../.dockerignore', import.meta.url), 'utf8');
  assert.deepEqual(ignore.split(/\r?\n/).filter(line => line && !line.startsWith('#')), ['**', '!Dockerfile', '!.dockerignore']);
});

test('license and third-party notices cover project source, Node.js and the EIP-1193 interface', () => {
  const license = readFileSync(new URL('../LICENSE', import.meta.url), 'utf8');
  assert.match(license, /^MIT License\r?$/m);
  assert.match(license, /Copyright \(c\) 2026/);
  assert.match(license, /Permission is hereby granted, free of charge/);
  assert.match(license, /THE SOFTWARE IS PROVIDED "AS IS"/);
  const notices = readFileSync(new URL('../THIRD_PARTY_LICENSES.md', import.meta.url), 'utf8');
  assert.match(notices, /zero external npm dependencies/);
  assert.match(notices, /Node\.js runtime/);
  assert.match(notices, /EIP-1193 provider API/);
});
