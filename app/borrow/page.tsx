import { BorrowScreen } from "./screen";

export const metadata = { title: "Marks - Borrow" };

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ symbol?: string }>;
}) {
  const params = await searchParams;
  return <BorrowScreen symbol={params.symbol} />;
}
