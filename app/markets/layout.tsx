import { RequireAccount } from "@/marks/components/require-account";
import type { ReactNode } from "react";

export const metadata = {
  title: "Marks - Perpetual markets.",
};

export default function MarketsLayout({ children }: { children: ReactNode }) {
  return <RequireAccount>{children}</RequireAccount>;
}
