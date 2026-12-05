"use client";

import { useSession } from "@/marks/lib/session";
import { useRouter } from "@/marks/lib/navigation";
import { useEffect, type ReactNode } from "react";

/** Signed-out visits to the desk go home. Wait until the wallet has settled. */
export function RequireAccount({ children }: { children: ReactNode }) {
  const { account, ready } = useSession();
  const router = useRouter();

  useEffect(() => {
    if (ready && !account) router.replace("/");
  }, [account, ready, router]);

  if (!ready || !account) return null;
  return children;
}
