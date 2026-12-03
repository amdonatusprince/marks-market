export type Network = "testnet" | "mainnet";

export const NETWORK_COOKIE = "marks-network";

export function readStoredNetwork(): Network {
  if (typeof document === "undefined") return "testnet";
  const match = document.cookie.match(
    new RegExp(`(?:^|;\\s*)${NETWORK_COOKIE}=(testnet|mainnet)(?:;|$)`),
  );
  return match?.[1] === "mainnet" ? "mainnet" : "testnet";
}

// Page data is the same for every visitor. The desk reads this network.
export const SERVED_NETWORK: Network = "testnet";

export function rpcUrl(_network: Network) {
  return "";
}

/** Marks program on devnet. The seat, position, loan and gift live here. */
export const MARKS_PROGRAM_ID = "3cwFSaMtqNWy3SvjePvQT3JR4XAkALn2HhZswvC6Guwh";

/** Marks test USDC on devnet. The faucet mints this. It is not Circle's USDC. */
export const DEVNET_USDC_MINT = "8NL4LDXPy1FZNPUV69ftq1MnR8GeSN6FjguHeemcDNSX";

export function contractFor(_network: Network) {
  return MARKS_PROGRAM_ID;
}

export function tokenFor(_network: Network) {
  return DEVNET_USDC_MINT;
}

export function oracleFor(_network: Network) {
  return "oracle2-6e889d.testnet";
}

export function intentsRecipient() {
  return "";
}
