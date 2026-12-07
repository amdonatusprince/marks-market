import { RequireAccount } from "@/marks/components/require-account";
import type { ReactNode } from "react";

export const metadata = { title: "Marks - Portfolio" };

export default function PortfolioLayout({ children }: { children: ReactNode }) {
  return <RequireAccount>{children}</RequireAccount>;
}
