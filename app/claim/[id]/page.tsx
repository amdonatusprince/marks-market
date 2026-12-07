import type { Metadata } from "next";

import { ClaimFlow } from "@/marks/components/claim-flow";

export const metadata: Metadata = {
  title: "Marks - A gift for you",
  description:
    "Someone sent you a gift on Marks. Open the link and sign in with a Solana wallet to claim it.",
  robots: { index: false, follow: false },
};

export default async function ClaimPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ClaimFlow giftId={/^\d{1,15}$/.test(id) ? Number(id) : null} />;
}
