"use client";

import { useEffect } from "react";

import { startPhoenixFeed } from "@/marks/lib/phoenix-feed";

/** Phoenix's live perp book. The position, the loan and the gift stay on Marks. */
export function PhoenixLive() {
  useEffect(() => {
    startPhoenixFeed();
  }, []);

  return null;
}
