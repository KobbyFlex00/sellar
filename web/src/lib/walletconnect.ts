// Varial's phone app talks to websites through WalletConnect's relay: requests
// go out from here, the person approves them in the app, and signatures come back.
import { SignClient } from "@walletconnect/sign-client";
import type { Wallet } from "./wallet";

const PROJECT_ID: string = import.meta.env.VITE_WALLETCONNECT_ID ?? "";
// From Varial's entry in WalletConnect's wallet directory.
const APP_LINK = "freighterwallet://wc-redirect";
const METHODS = ["stellar_signXDR", "stellar_signMessage"];
const CHAINS: Record<string, string> = {
  "Test SDF Network ; September 2015": "stellar:testnet",
  "Public Global Stellar Network ; September 2015": "stellar:pubnet",
};

export function varialLink(uri: string): string {
  return `${APP_LINK}?uri=${encodeURIComponent(uri)}`;
}

/** WalletConnect often rejects with plain objects, which would show as "[object Object]". */
function asError(e: unknown): Error {
  if (e instanceof Error) return e;
  const message = (e as { message?: unknown } | null)?.message;
  return new Error(typeof message === "string" && message ? message : "Varial didn't respond. Please try again.");
}

type Client = Awaited<ReturnType<typeof SignClient.init>>;
let started: Promise<Client> | undefined;

function client(): Promise<Client> {
  if (!started) {
    started = SignClient.init({
      projectId: PROJECT_ID,
      telemetryEnabled: false,
      metadata: {
        name: "Sellar",
        description: "Pay when it arrives: cross-border trade escrow on Stellar",
        url: location.origin,
        icons: [`${location.origin}/icon.png`],
      },
    });
    started.catch(() => (started = undefined)); // let the next tap retry
  }
  return started;
}

function chainFor(passphrase: string): string {
  const chain = CHAINS[passphrase];
  if (!chain) throw new Error("Varial can't use this private test network. Use a demo wallet instead.");
  return chain;
}

type Session = ReturnType<Client["session"]["getAll"]>[number];

/** The wallet's address on this network, if the session can do what Sellar needs. */
function addressOf(session: Session, chain: string): string | undefined {
  const granted = session.namespaces.stellar;
  if (!granted || !METHODS.every((m) => granted.methods.includes(m))) return undefined;
  return granted.accounts.find((a) => a.startsWith(`${chain}:`))?.slice(chain.length + 1);
}

function findSession(wc: Client, chain: string, address?: string): Session | undefined {
  return wc.session
    .getAll()
    .filter((s) => s.expiry * 1000 > Date.now())
    .sort((a, b) => b.expiry - a.expiry)
    .find((s) => { const a = addressOf(s, chain); return a && (!address || a === address); });
}

function open(wc: Client, chain: string, address: string): Wallet {
  async function ask<T>(method: string, params: object): Promise<T> {
    // Looked up each time: the person may have reconnected since.
    const session = findSession(wc, chain, address);
    if (!session) throw new Error("Varial is no longer connected. Sign out, then sign in again.");
    try {
      return await wc.request<T>({ topic: session.topic, chainId: chain, request: { method, params } });
    } catch (e) {
      throw asError(e);
    }
  }
  return {
    kind: "varial",
    address,
    async signMessage(message) {
      return (await ask<{ signature: string }>("stellar_signMessage", { message })).signature;
    },
    async signTransaction(xdr) {
      const { signedXDR } = await ask<{ signedXDR: string }>("stellar_signXDR", { xdr });
      return { signedTxXdr: signedXDR, signerAddress: address };
    },
  };
}

/** Ask Varial to connect. `onLink` gets the link that opens the request in the app. */
export async function connectVarialApp(
  passphrase: string, onLink: (link: string) => void, cancelled: AbortSignal,
): Promise<Wallet> {
  const chain = chainFor(passphrase);
  const wc = await client();
  try {
    const { uri, approval } = await wc.connect({
      optionalNamespaces: { stellar: { chains: [chain], methods: METHODS, events: ["accountsChanged"] } },
    });
    if (!uri) throw new Error("Couldn't start the connection. Please try again.");
    const stopped = new Promise<never>((_, reject) => {
      const stop = () => reject(new Error("Connection cancelled."));
      if (cancelled.aborted) stop();
      cancelled.addEventListener("abort", stop, { once: true });
    });
    const approved = approval();
    approved.catch(() => undefined); // it can still expire after a cancel
    onLink(varialLink(uri));
    const session = await Promise.race([approved, stopped]);
    const address = addressOf(session, chain);
    if (!address) throw new Error("Varial didn't share a wallet for this network. Switch it to Test Net and try again.");
    return open(wc, chain, address);
  } catch (e) {
    throw asError(e);
  }
}

/** Pick up an earlier connection after a page reload, without asking again. */
export async function resumeVarialApp(passphrase: string, address: string): Promise<Wallet> {
  const chain = chainFor(passphrase);
  const wc = await client();
  if (!findSession(wc, chain, address)) throw new Error("Varial is no longer connected.");
  return open(wc, chain, address);
}

export async function disconnectVarialApp(address: string): Promise<void> {
  const wc = await client();
  const mine = wc.session.getAll().filter((s) =>
    s.namespaces.stellar?.accounts.some((a) => a.endsWith(`:${address}`)));
  await Promise.allSettled(mine.map((s) =>
    wc.disconnect({ topic: s.topic, reason: { code: 6000, message: "Signed out" } })));
}
