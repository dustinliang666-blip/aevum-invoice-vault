export const CHAIN_ID = 44005;
export const CHAIN_ID_HEX = '0xabe5';
export const CHAIN_NAME = 'QDay Aevum Testnet';
export const DEFAULT_RPC_URL = 'https://rpc-test.qday.info';
export const DEFAULT_EXPLORER_URL = 'https://explorer-test.qday.info';
export const NATIVE_CURRENCY = Object.freeze({ name: 'tQDAY', symbol: 'tQDAY', decimals: 18 });
export const TUSD8_CONTRACT = '0x456569838f1d43009A91ebA4263147Afd7233483';
export const TUSD8_DECIMALS = 6;

const ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const ZERO_ADDRESS = /^0x0{40}$/;
const TX_HASH = /^0x[a-fA-F0-9]{64}$/;

function chainMatches(value) {
  return typeof value === 'string' && /^0x[a-f0-9]+$/i.test(value) && BigInt(value) === BigInt(CHAIN_ID);
}

function isUnknownChain(error) {
  if (error?.code === 4001 || error?.code === '4001') return false;
  const codes = [error?.code, error?.data?.originalError?.code];
  return codes.some(code => code === 4902 || code === '4902');
}

async function addChain(provider) {
  await provider.request({ method: 'wallet_addEthereumChain', params: [{
    chainId: CHAIN_ID_HEX,
    chainName: CHAIN_NAME,
    nativeCurrency: { ...NATIVE_CURRENCY },
    rpcUrls: [DEFAULT_RPC_URL],
    blockExplorerUrls: [DEFAULT_EXPLORER_URL],
  }] });
}

export async function ensureAevumChain(provider = globalThis.window?.ethereum) {
  if (typeof provider?.request !== 'function') throw new TypeError('An EIP-1193 wallet provider is required');

  let chainId;
  try {
    chainId = await provider.request({ method: 'eth_chainId' });
  } catch (error) {
    if (!isUnknownChain(error)) throw error;
    chainId = null;
  }
  if (chainMatches(chainId)) return CHAIN_ID;

  const switchChain = () => provider.request({
    method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN_ID_HEX }],
  });
  if (chainId == null) {
    await addChain(provider);
    await switchChain();
  } else {
    try {
      await switchChain();
    } catch (error) {
      if (!isUnknownChain(error)) throw error;
      await addChain(provider);
      await switchChain();
    }
  }

  const activeChain = await provider.request({ method: 'eth_chainId' });
  if (!chainMatches(activeChain)) throw new Error(`Wallet did not activate ${CHAIN_NAME}`);
  return CHAIN_ID;
}

export function encodeTusd8TransferCalldata(recipient, amountMicroBigInt) {
  if (typeof recipient !== 'string' || !ADDRESS.test(recipient)) throw new TypeError('Invalid recipient address');
  if (typeof amountMicroBigInt !== 'bigint') throw new TypeError('Amount must be a BigInt in micro tUSD8');
  if (amountMicroBigInt <= 0n || amountMicroBigInt >= 2n ** 256n) {
    throw new RangeError('Amount must be a positive uint256');
  }
  const addressWord = recipient.slice(2).toLowerCase().padStart(64, '0');
  const amountWord = amountMicroBigInt.toString(16).padStart(64, '0');
  return `0xa9059cbb${addressWord}${amountWord}`;
}

// The provider opens its own approval prompt and returns the broadcast hash.
export async function sendTusd8InvoicePayment(provider = globalThis.window?.ethereum, {
  from, to, amountMicro, tokenAddress,
}) {
  const token = tokenAddress || TUSD8_CONTRACT;
  const calldata = encodeTusd8TransferCalldata(to, amountMicro);
  for (const [label, address] of [['payer', from], ['payee', to], ['token', token]]) {
    if (typeof address !== 'string' || !ADDRESS.test(address) || ZERO_ADDRESS.test(address)) {
      throw new TypeError(`Invalid ${label} address for payment`);
    }
  }

  const chainId = await ensureAevumChain(provider);
  const txHash = await provider.request({
    method: 'eth_sendTransaction', params: [{ from, to: token, data: calldata, value: '0x0' }],
  });
  if (typeof txHash !== 'string' || !TX_HASH.test(txHash)) throw new Error('Wallet returned an invalid transaction hash');
  return { txHash, chainId, calldata, explorerTxUrl: `${DEFAULT_EXPLORER_URL}/tx/${txHash}` };
}
