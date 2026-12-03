import { isLedgerRead, readLedger } from "@/marks/lib/ledger";
import { mockCall } from "@/marks/lib/mock-chain";
import { contractFor, type Network } from "@/marks/lib/network";
import type { Trader } from "@/marks/lib/rpc";

export function contractId(network: Network = "testnet") {
  return contractFor(network);
}

export async function viewClient<T>(
  _network: Network,
  method: string,
  args: object,
): Promise<T> {
  if (isLedgerRead(method)) return readLedger<T>(method, args as Record<string, unknown>);
  return mockCall<T>(method, args);
}

export type { Trader };
