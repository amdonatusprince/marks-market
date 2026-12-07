import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export const dynamic = "force-dynamic";

const KEY_PATH = path.join(homedir(), "Desktop", "marks-dev-key.json");

/**
 * Local development only. The browser wallet reads the desktop keypair so a
 * refresh stays signed in. Production never serves this, and the file stays
 * on the desktop, outside the repo.
 */
export async function GET() {
  if (process.env.NODE_ENV === "production") {
    return new Response(null, { status: 404 });
  }
  try {
    const text = await readFile(KEY_PATH, "utf8");
    return new Response(text, {
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
      },
    });
  } catch {
    return Response.json(
      { error: "The desktop dev key is not on this machine." },
      { status: 404 },
    );
  }
}
