"use client";

import { useEffect, useState } from "react";

import { Notice, PageHead, PageShell } from "@/marks/components/market-board";
import { PortfolioDesk } from "@/marks/components/portfolio-desk";
import { mockCall } from "@/marks/lib/mock-chain";
import type { Market } from "@/marks/lib/rpc";

function read() {
  return {
    markets: mockCall<Market[]>("get_markets"),
  };
}

export default function PortfolioPage() {
  const [data, setData] = useState(read);

  useEffect(() => {
    const pull = () => setData(read());
    window.addEventListener("marks-prices", pull);
    return () => window.removeEventListener("marks-prices", pull);
  }, []);

  return (
    <PageShell>
      {data.markets.length > 0 ? (
        <>
          <PageHead label="Everything you hold" title="Your" italic="portfolio." />
          <PortfolioDesk markets={data.markets} />
        </>
      ) : (
        <Notice title="The portfolio could not load" body="The books could not be read." />
      )}
    </PageShell>
  );
}
