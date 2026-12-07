export const dynamic = "force-dynamic";

/** Forwards JSON-RPC from the browser. The upstream URL stays on the server. */
export async function POST(request: Request) {
  const upstream = process.env.NEXT_PUBLIC_SOLANA_RPC;
  if (!upstream) {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32603, message: "RPC is not configured" } },
      { status: 500 },
    );
  }
  try {
    const response = await fetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: await request.text(),
      cache: "no-store",
    });
    return new Response(await response.text(), {
      status: response.status,
      headers: { "content-type": "application/json" },
    });
  } catch {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32603, message: "The RPC could not be reached" } },
      { status: 502 },
    );
  }
}
