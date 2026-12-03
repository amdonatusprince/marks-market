/** Phoenix Legacy on Solana devnet. Same program id as mainnet. */
export const PHOENIX_PROGRAM_ID =
  "PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY";

export const SOLANA_CLUSTER = "devnet" as const;

/** The page calls this app. The server route forwards to the RPC, in development and in production. */
export function rpcEndpoint() {
  if (typeof window !== "undefined") return `${window.location.origin}/api/rpc`;
  return "http://localhost:3000/api/rpc";
}

export function truncateAddress(address: string, chars = 4) {
  if (address.length <= chars * 2 + 3) return address;
  return `${address.slice(0, chars)}...${address.slice(-chars)}`;
}

export function explorerAddressUrl(address: string) {
  return `https://solscan.io/account/${address}?cluster=${SOLANA_CLUSTER}`;
}
