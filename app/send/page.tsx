"use client";

import { useEffect, useState } from "react";

import { Notice, PageShell } from "@/marks/components/market-board";
import { SendPage } from "@/marks/components/send-page";
import { mockCall } from "@/marks/lib/mock-chain";
import type { Market } from "@/marks/lib/rpc";

function read() {
  return {
    markets: mockCall<Market[]>("get_markets"),
  };
}

export default function Send() {
  const [data, setData] = useState(read);

  useEffect(() => {
    const pull = () => setData(read());
    window.addEventListener("marks-prices", pull);
    return () => window.removeEventListener("marks-prices", pull);
  }, []);

  if (data.markets.length > 0) {
    return <SendPage markets={data.markets} />;
  }
  return (
    <PageShell>
      <Notice title="Gifts could not load" body="The books could not be read." />
    </PageShell>
  );
}
