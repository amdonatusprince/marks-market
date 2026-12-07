import { RequireAccount } from "@/marks/components/require-account";
import type { ReactNode } from "react";

export const metadata = { title: "Marks - Borrow" };

export default function BorrowLayout({ children }: { children: ReactNode }) {
  return <RequireAccount>{children}</RequireAccount>;
}
