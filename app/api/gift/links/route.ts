const saved = new Map<string, Record<string, string>>();

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    op?: string;
    accountId?: string;
    links?: Record<string, string>;
  };
  const account = body.accountId ?? "";
  if (!account) return Response.json({ error: "Sign in to continue." }, { status: 400 });
  const current = saved.get(account) ?? {};
  if (body.op === "store") {
    saved.set(account, { ...current, ...(body.links ?? {}) });
  }
  return Response.json({ links: saved.get(account) ?? {} });
}
