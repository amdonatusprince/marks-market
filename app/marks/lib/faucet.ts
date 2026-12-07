/** 2,000 test USDC, in atoms. */
export const FAUCET_AMOUNT = 2_000_000_000n;

/** A wallet can claim once per hour. */
export const FAUCET_WAIT_MS = 60 * 60 * 1000;

export function faucetMessage(account: string, issuedAt: number) {
  return new TextEncoder().encode(`marks-faucet:${account}:${issuedAt}`);
}
