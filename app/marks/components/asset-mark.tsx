"use client";

import { useState } from "react";

type Asset = {
  symbol: string;
  name?: string;
  logo?: string;
  color?: string;
};

/** The publisher's logo, or the first letter when the image is missing. */
export function AssetMark({ asset, size = 28 }: { asset: Asset; size?: number }) {
  const [failed, setFailed] = useState(false);
  const label = (asset.name || asset.symbol.replace(/-PERP$/, "")).trim();
  const letter = label.slice(0, 1).toUpperCase() || "•";
  const show = Boolean(asset.logo) && !failed;

  return (
    <span
      className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full"
      style={{
        width: size,
        height: size,
        backgroundColor: asset.color ? `${asset.color}24` : "var(--bg-raised)",
        boxShadow: `inset 0 0 0 1px ${asset.color ? `${asset.color}66` : "var(--line)"}`,
      }}
      aria-hidden="true"
    >
      {show ? (
        // The logo is an SVG from the price publisher's CDN.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={asset.logo}
          alt=""
          width={size}
          height={size}
          className="h-full w-full object-contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <span
          className="font-semibold leading-none"
          style={{ fontSize: Math.max(10, Math.round(size * 0.42)), color: asset.color }}
        >
          {letter}
        </span>
      )}
    </span>
  );
}
