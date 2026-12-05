"use client";

import type { ReactNode } from "react";

import { MarksMark } from "@/marks/components/chain-icon";
import Link from "@/marks/components/link";
import { Grain } from "@/marks/components/marks/Grain";
import { SiteNav } from "@/marks/components/marks/SiteNav";
import { ToastProvider } from "@/marks/components/toast";
import { PhoenixLive } from "@/marks/components/phoenix-live";
import { SessionProvider, useSession } from "@/marks/lib/session";
import { SERVED_NETWORK } from "@/marks/lib/network";

const FOOTER_LINKS = [
  ["/markets", "Perps"],
  ["/stocks", "Stocks"],
  ["/borrow", "Borrow"],
  ["/send", "Send a gift"],
  ["/faucet", "Faucet"],
] as const;

export function MarksShell({ children }: { children: ReactNode }) {
  return (
    <SessionProvider initialNetwork={SERVED_NETWORK}>
      <ToastProvider>
        <div className="marks-app flex min-h-dvh flex-col bg-bg font-body text-ink antialiased">
          <div className="ambient" aria-hidden="true">
            <span className="ambient-orb ambient-orb-a" />
            <span className="ambient-orb ambient-orb-b" />
            <span className="ambient-orb ambient-orb-c" />
          </div>
          <PhoenixLive />
          <SiteNav />
          <main className="relative z-[1] flex w-full flex-1 flex-col">{children}</main>
          <MarksFooter />
          <Grain fixed />
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}

function MarksFooter() {
  const { account } = useSession();
  return (
    <footer className="relative z-[1] shrink-0 border-t border-line">
      <div className="mx-auto flex max-w-[1440px] flex-col gap-3 px-4 py-6 sm:flex-row sm:items-center sm:justify-between md:px-6">
        <Link
          className="site-brand site-brand-link min-h-11"
          href="/"
          aria-label="Marks, home"
        >
          <MarksMark />
          <span className="site-wordmark">Marks</span>
        </Link>
        {account ? (
          <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-1">
            {FOOTER_LINKS.map(([href, label]) => (
              <Link
                key={href}
                href={href}
                className="inline-flex min-h-10 items-center hover:text-ink focus-visible:ring-2 focus-visible:ring-ring"
              >
                {label}
              </Link>
            ))}
          </nav>
        ) : null}
      </div>
    </footer>
  );
}
