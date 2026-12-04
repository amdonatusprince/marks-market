/** Reads a Solana keypair the user uploaded. The bytes stay in memory. */

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function keyBytesFromText(text: string): Uint8Array {
  const raw = text.replace(/^\uFEFF/, "").trim();
  if (!raw) throw new Error("That file is empty.");

  if (raw.startsWith("[") || raw.startsWith("{")) {
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error("That JSON key file could not be read.");
    }
    const list = Array.isArray(data)
      ? data
      : isRecord(data)
        ? (data.secretKey ?? data.privateKey ?? data.secret)
        : undefined;
    if (Array.isArray(list)) return bytesFromNumbers(list);
    if (typeof list === "string") return bytesFromBase58(list.trim());
    throw new Error(
      "Use a Solana keypair file, or a JSON file with a secretKey.",
    );
  }

  return bytesFromBase58(raw);
}

function bytesFromNumbers(list: unknown[]): Uint8Array {
  if (
    list.length !== 64 ||
    !list.every((value) => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 255)
  ) {
    throw new Error("A Solana keypair file is a list of 64 numbers.");
  }
  return Uint8Array.from(list as number[]);
}

function bytesFromBase58(text: string): Uint8Array {
  if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(text)) {
    throw new Error("That file is not a Solana key.");
  }
  const bytes = decodeBase58(text);
  if (bytes.length !== 64) {
    throw new Error("That key is not a 64-byte Solana secret.");
  }
  return bytes;
}

function decodeBase58(text: string): Uint8Array {
  const values = [0];
  for (const char of text) {
    let carry = BASE58.indexOf(char);
    if (carry < 0) throw new Error("That file is not a Solana key.");
    for (let i = 0; i < values.length; i += 1) {
      carry += values[i]! * 58;
      values[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      values.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (const char of text) {
    if (char === "1") values.push(0);
    else break;
  }
  return Uint8Array.from(values.reverse());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
