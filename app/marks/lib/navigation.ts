"use client";

import { useMemo } from "react";
import { usePathname as useNextPathname, useRouter as useNextRouter } from "next/navigation";

export function usePathname() {
  return useNextPathname();
}

export function useRouter() {
  const router = useNextRouter();
  return useMemo(
    () => ({
      push: (to: string) => router.push(to),
      replace: (to: string) => router.replace(to),
      refresh: () => router.refresh(),
    }),
    [router],
  );
}
