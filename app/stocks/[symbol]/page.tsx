"use client";

import { useParams } from "next/navigation";

import { StockTicket } from "@/marks/components/stock-ticket";

export default function StockPage() {
  const params = useParams<{ symbol: string }>();
  const symbol = decodeURIComponent(params.symbol ?? "").toUpperCase();
  return <StockTicket symbol={symbol} />;
}
