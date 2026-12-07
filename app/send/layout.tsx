import { RequireAccount } from "@/marks/components/require-account";
import type { ReactNode } from "react";

export const metadata = {
  title: "Marks - Send a gift",
  description: "Send USDC or a perp position as one link.",
};

export default function SendLayout({ children }: { children: ReactNode }) {
  return <RequireAccount>{children}</RequireAccount>;
}
