import type { NextConfig } from "next";
import path from "node:path";
import { fileURLToPath } from "node:url";

const nextConfig: NextConfig = {
  // A one-letter app folder is not picked up by this Next dev server, so /g/:id rewrites to the claim page.
  async rewrites() {
    return [{ source: "/g/:id", destination: "/claim/:id" }];
  },
  agentRules: false,
  turbopack: {
    root: path.dirname(fileURLToPath(import.meta.url)),
  },
  transpilePackages: [
    "@solana/wallet-adapter-base",
    "@solana/wallet-adapter-react",
    "@solana/wallet-adapter-react-ui",
    "@solana/wallet-adapter-wallets",
    "@ellipsis-labs/phoenix-sdk",
  ],
};

export default nextConfig;
