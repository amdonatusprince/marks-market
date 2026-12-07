import { readFile, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import { ed25519 } from "@noble/curves/ed25519";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

import { FAUCET_AMOUNT, FAUCET_WAIT_MS, faucetMessage } from "@/marks/lib/faucet";
import { DEVNET_USDC_MINT } from "@/marks/lib/network";
export const dynamic = "force-dynamic";

const KEY_PATH = path.join(homedir(), "Desktop", "marks-dev-key.json");
const CLAIMS_PATH = path.join(tmpdir(), "marks-faucet-claims.json");
const MINT = new PublicKey(DEVNET_USDC_MINT);
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const FRESH_MS = 2 * 60 * 1000;

type Claims = Record<string, number>;

function associated(owner: PublicKey) {
  return PublicKey.findProgramAddressSync(
    [owner.toBytes(), TOKEN.toBytes(), MINT.toBytes()],
    ASSOCIATED,
  )[0];
}

async function readClaims(): Promise<Claims> {
  try {
    return JSON.parse(await readFile(CLAIMS_PATH, "utf8")) as Claims;
  } catch {
    return {};
  }
}

async function authority() {
  const text = await readFile(KEY_PATH, "utf8");
  const list = JSON.parse(text) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(list));
}

function nextClaim(claims: Claims, account: string) {
  const last = claims[account] ?? 0;
  return last + FAUCET_WAIT_MS;
}

export async function GET(request: Request) {
  if (process.env.NODE_ENV === "production") {
    return new Response(null, { status: 404 });
  }
  const account = new URL(request.url).searchParams.get("account") ?? "";
  const claims = await readClaims();
  const at = account ? nextClaim(claims, account) : 0;
  return Response.json({
    amount: FAUCET_AMOUNT.toString(),
    nextClaimAt: at > Date.now() ? at : 0,
  });
}

export async function POST(request: Request) {
  if (process.env.NODE_ENV === "production") {
    return new Response(null, { status: 404 });
  }
  const body = (await request.json().catch(() => null)) as {
    account?: string;
    signature?: string;
    issuedAt?: number;
  } | null;
  const account = body?.account ?? "";
  const issuedAt = Number(body?.issuedAt);
  const signature = body?.signature ?? "";
  let owner: PublicKey;
  try {
    owner = new PublicKey(account);
  } catch {
    return Response.json({ error: "Sign in to claim test USDC." }, { status: 400 });
  }
  if (!Number.isFinite(issuedAt) || Math.abs(Date.now() - issuedAt) > FRESH_MS) {
    return Response.json({ error: "That claim expired. Try again." }, { status: 400 });
  }
  const proof = Buffer.from(signature, "hex");
  const message = faucetMessage(owner.toBase58(), issuedAt);
  const valid =
    proof.length === 64 &&
    ed25519.verify(proof, message, owner.toBytes());
  if (!valid) {
    return Response.json({ error: "The wallet signature did not match." }, { status: 400 });
  }

  const claims = await readClaims();
  const at = nextClaim(claims, owner.toBase58());
  if (at > Date.now()) {
    return Response.json(
      { error: "This wallet already claimed this hour.", nextClaimAt: at },
      { status: 429 },
    );
  }

  try {
    const upstream = process.env.NEXT_PUBLIC_SOLANA_RPC;
    if (!upstream) {
      return Response.json({ error: "RPC is not configured." }, { status: 500 });
    }
    const payer = await authority();
    const connection = new Connection(upstream, {
      commitment: "confirmed",
      disableRetryOnRateLimit: true,
    });
    const destination = associated(owner);
    const amount = Buffer.alloc(9);
    amount[0] = 7;
    amount.writeBigUInt64LE(FAUCET_AMOUNT, 1);
    const instructions = [
      new TransactionInstruction({
        programId: ASSOCIATED,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: destination, isSigner: false, isWritable: true },
          { pubkey: owner, isSigner: false, isWritable: false },
          { pubkey: MINT, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: TOKEN, isSigner: false, isWritable: false },
        ],
        data: Buffer.from([1]),
      }),
      new TransactionInstruction({
        programId: TOKEN,
        keys: [
          { pubkey: MINT, isSigner: false, isWritable: true },
          { pubkey: destination, isSigner: false, isWritable: true },
          { pubkey: payer.publicKey, isSigner: true, isWritable: false },
        ],
        data: amount,
      }),
    ];
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    const transaction = new VersionedTransaction(
      new TransactionMessage({
        payerKey: payer.publicKey,
        recentBlockhash: blockhash,
        instructions,
      }).compileToV0Message(),
    );
    transaction.sign([payer]);
    const signatureOut = await connection.sendTransaction(transaction);
    await connection.confirmTransaction(
      { signature: signatureOut, blockhash, lastValidBlockHeight },
      "confirmed",
    );
    claims[owner.toBase58()] = Date.now();
    await writeFile(CLAIMS_PATH, JSON.stringify(claims));
    return Response.json({
      signature: signatureOut,
      amount: FAUCET_AMOUNT.toString(),
      nextClaimAt: Date.now() + FAUCET_WAIT_MS,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The faucet could not mint.";
    return Response.json({ error: message }, { status: 500 });
  }
}
