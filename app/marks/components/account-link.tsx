"use client";

import Link from "@/marks/components/link";
import { useSession } from "@/marks/lib/session";
import type { ReactNode } from "react";

/** Desk links stay on the page until a wallet is connected, then open sign-in. */
export function AccountLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  const { account, ready, openDialog } = useSession();
  return (
    <Link
      href={href}
      className={className}
      onClick={(event) => {
        if (ready && account) return;
        event.preventDefault();
        if (ready) openDialog();
      }}
    >
      {children}
    </Link>
  );
}
