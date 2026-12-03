import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { MarksShell } from "@/marks/components/marks-shell";
import { SITE_DESCRIPTION } from "@/marks/lib/site-meta";
import { SolanaProvider } from "@/marks/lib/solana";

import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Marks - Trade, borrow and gift on Solana",
    template: "%s",
  },
  description: SITE_DESCRIPTION,
  applicationName: "Marks",
  icons: {
    icon: [{ url: "/favicon.svg", type: "image/svg+xml" }],
    apple: [{ url: "/icon-180.svg" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#0e0809",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <SolanaProvider>
          <MarksShell>{children}</MarksShell>
        </SolanaProvider>
      </body>
    </html>
  );
}
