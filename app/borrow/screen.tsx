"use client";

import { useEffect, useState } from "react";

import { BorrowDesk } from "@/marks/components/borrow-desk";
import { Notice, PageHead, PageShell } from "@/marks/components/market-board";
import { mockCall } from "@/marks/lib/mock-chain";
import { useSession } from "@/marks/lib/session";
import type { Market } from "@/marks/lib/rpc";
import { viewMarks, type Pool } from "@/marks/lib/v2";

const EMPTY_POOL: Pool = { cash: "0", lent: "0", fees: "0", bad_debt: "0" };

function read() {
  return {
    markets: mockCall<Market[]>("get_markets"),
  };
}

export function BorrowScreen({ symbol }: { symbol?: string | undefined }) {
  const { network } = useSession();
  const [data, setData] = useState(read);
  const [pool, setPool] = useState<Pool>(EMPTY_POOL);

  useEffect(() => {
    const pull = () => setData(read());
    window.addEventListener("marks-prices", pull);
    return () => window.removeEventListener("marks-prices", pull);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const pull = () => {
      void viewMarks<Pool>(network, "get_pool")
        .then((next) => {
          if (!cancelled) setPool(next);
        })
        .catch(() => undefined);
    };
    pull();
    window.addEventListener("marks-traded", pull);
    return () => {
      cancelled = true;
      window.removeEventListener("marks-traded", pull);
    };
  }, [network]);

  return (
    <PageShell>
      {data.markets.length > 0 ? (
        <>
          <PageHead
            title="Spend it"
            italic="without selling it."
            lede="Borrow USDC against an open perp. The loan stays on the position until you repay it."
          />
          <BorrowDesk markets={data.markets} pool={pool} initialSymbol={symbol} />
        </>
      ) : (
        <Notice title="Loans could not load" body="The lending pool could not be read." />
      )}
    </PageShell>
  );
}
