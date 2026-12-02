import { checksumAddress } from '../chain/aevumAdapter.mjs';

export const CHAIN_ID = 44005;
export const CHAIN_ID_HEX = '0xabe5';
export const CHAIN_NAME = 'QDay Aevum Testnet';
export const DEFAULT_RPC_URL = 'https://rpc-test.qday.info';
export const DEFAULT_WS_URL = 'wss://rpc-test.qday.info';
export const DEFAULT_EXPLORER_URL = 'https://explorer-test.qday.info';
export const EXPLORER_API_URL = 'https://explorer-test.qday.info/api';
export const NATIVE_TOKEN = 'tQDAY';
export const NATIVE_TOKEN_DECIMALS = 18;
export const TUSD8_CONTRACT = '0x456569838f1d43009A91ebA4263147Afd7233483';
export const TUSD8_DECIMALS = 6;
export const WEB_FAUCET_URL = 'https://faucet.qday.info/en';
export const DISCORD_FAUCET_INVITE = 'https://discord.gg/bYPhjmrSfK';
export const DORAHACKS_TRACK = 'Invoice Payments';
export const DORAHACKS_TRACK_ID = 4725;
export const DORAHACKS_SUBMISSION_CUTOFF = '2026-12-11 16:00 CST';
export const DORAHACKS_DEMO_DAY = '2026-12-15 14:00 CST';

const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;

export const AEVUM_TESTNET_CONFIG = Object.freeze({
  chainId: CHAIN_ID,
  chainIdHex: CHAIN_ID_HEX,
  chainName: CHAIN_NAME,
  rpcUrl: DEFAULT_RPC_URL,
  wsUrl: DEFAULT_WS_URL,
  explorerUrl: DEFAULT_EXPLORER_URL,
  explorerApiUrl: EXPLORER_API_URL,
  nativeCurrency: Object.freeze({
    name: NATIVE_TOKEN,
    symbol: NATIVE_TOKEN,
    decimals: NATIVE_TOKEN_DECIMALS,
  }),
  tusd8: Object.freeze({
    symbol: 'tUSD8',
    contractAddress: TUSD8_CONTRACT,
    decimals: TUSD8_DECIMALS,
  }),
  faucets: Object.freeze({
    webUrl: WEB_FAUCET_URL,
    discordInvite: DISCORD_FAUCET_INVITE,
  }),
  dorahacks: Object.freeze({
    track: DORAHACKS_TRACK,
    trackId: DORAHACKS_TRACK_ID,
    submissionCutoffCst: DORAHACKS_SUBMISSION_CUTOFF,
    demoDayCst: DORAHACKS_DEMO_DAY,
  }),
});

export function normalizeTxHash(txHash) {
  if (typeof txHash !== 'string' || !TX_HASH_RE.test(txHash)) {
    throw new TypeError('Expected a 0x-prefixed 32-byte transaction hash.');
  }
  return txHash.toLowerCase();
}

export function normalizeAddress(address) {
  return checksumAddress(address);
}

export function normalizePublicHttpsBaseUrl(value, label = 'URL') {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`${label} must be a non-empty HTTPS URL.`);
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new TypeError(`${label} must be a valid HTTPS URL.`);
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new TypeError(`${label} must use public HTTPS without credentials, a query, or a fragment.`);
  }
  return parsed.href.replace(/\/+$/, '');
}

export function buildExplorerTxUrl(txHash, explorerBaseUrl = DEFAULT_EXPLORER_URL) {
  const base = normalizePublicHttpsBaseUrl(explorerBaseUrl, 'Explorer URL');
  return `${base}/tx/${normalizeTxHash(txHash)}`;
}

export function buildExplorerAddressUrl(address, explorerBaseUrl = DEFAULT_EXPLORER_URL) {
  const base = normalizePublicHttpsBaseUrl(explorerBaseUrl, 'Explorer URL');
  return `${base}/address/${normalizeAddress(address)}`;
}
