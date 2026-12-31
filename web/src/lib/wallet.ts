import varial from "@stellar/varial-sdk";
import { hash, Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { api } from "./api";

export type Wallet = {
  kind: "varial" | "demo" | "email";
  address: string;
  /** What was typed to sign up. Sellar's server doesn't keep it. */
  email?: string;
  signMessage(message: string): Promise<string>;
  signTransaction(xdr: string): Promise<{ signedTxXdr: string; signerAddress: string }>;
  /** Sign an approval for the shared arbiter account. Takes and returns base64. */
  signAuth?(preimage: string): Promise<string>;
};
export type DemoWallet = { label: string; hint: string; secret: string };

const MAINNET = "Public Global Stellar Network ; September 2015";

/** Throwaway keys written by scripts/deploy.mjs. Never present for mainnet. */
export const demoWallets: DemoWallet[] = JSON.parse(import.meta.env.VITE_DEMO_WALLETS || "[]");

function base64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

export function openDemo(demo: DemoWallet, passphrase: string): Wallet {
  if (passphrase === MAINNET) throw new Error("Demo wallets are disabled on mainnet.");
  const pair = Keypair.fromSecret(demo.secret);
  const address = pair.publicKey();
  return {
    kind: "demo",
    address,
    async signMessage(message) {
      return base64(pair.signMessage(message));
    },
    async signTransaction(xdr) {
      const tx = TransactionBuilder.fromXDR(xdr, passphrase);
      tx.sign(pair);
      return { signedTxXdr: tx.toXDR(), signerAddress: address };
    },
    async signAuth(preimage) {
      return base64(pair.sign(hash(Uint8Array.from(atob(preimage), (c) => c.charCodeAt(0)))));
    },
  };
}

/** A secret that stays in this browser, so only it can open the email accounts made here. */
export function thisBrowser(): string {
  const KEY = "sellar.device";
  let device = localStorage.getItem(KEY);
  if (!device) {
    device = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(KEY, device);
  }
  return device;
}

/** An account opened with an email address: Sellar keeps the wallet and signs for it. */
export function openEmail(address: string, email: string): Wallet {
  return {
    kind: "email",
    address,
    email,
    signMessage: () => Promise.reject(new Error("Email accounts don't sign messages.")),
    async signTransaction(xdr) {
      const signed = await api<{ xdr: string }>("/account/sign", "POST", { xdr });
      return { signedTxXdr: signed.xdr, signerAddress: address };
    },
  };
}

function check<T extends { error?: { message: string } }>(result: T): T {
  if (result.error) throw new Error(result.error.message);
  return result;
}

const NETWORK_NAMES: Record<string, string> = {
  PUBLIC: "Main Net",
  TESTNET: "Test Net",
  "Test SDF Network ; September 2015": "Test Net",
  [MAINNET]: "Main Net",
};

/** Say exactly which network to pick, using the names Varial shows. */
export function wrongNetwork(current: string, wanted: string): string {
  const now = `Varial is on ${NETWORK_NAMES[current] ?? current}.`;
  const target = NETWORK_NAMES[wanted];
  return target
    ? `${now} Open Varial, switch the network to ${target}, then try again.`
    : `${now} This copy of Sellar runs on a private test network, so use a demo wallet instead.`;
}

/** Phones have no browser extension, and that includes the browser inside Varial's own app. */
export function onPhone(userAgent = navigator.userAgent): boolean {
  const injected = (globalThis as { stellar?: { platform?: string } }).stellar;
  return injected?.platform === "mobile" || /Android|iPhone|iPad|iPod/i.test(userAgent);
}

/** Varial is the wallet that used to be called Freighter. */
export async function openVarial(passphrase: string): Promise<Wallet> {
  const { isConnected } = await varial.isConnected();
  if (!isConnected) throw new Error("Varial isn't installed in this browser. Get the extension at varialwallet.com, then reload.");
  const { address } = check(await varial.requestAccess());
  const network = check(await varial.getNetworkDetails());
  if (network.networkPassphrase !== passphrase) {
    throw new Error(wrongNetwork(network.network, passphrase));
  }
  const opts = { networkPassphrase: passphrase, address };
  return {
    kind: "varial",
    address,
    async signMessage(message) {
      const { signedMessage } = check(await varial.signMessage(message, opts));
      if (!signedMessage) throw new Error("Varial did not sign the message.");
      return typeof signedMessage === "string" ? signedMessage : base64(signedMessage);
    },
    async signTransaction(xdr) {
      return check(await varial.signTransaction(xdr, opts));
    },
    async signAuth(preimage) {
      const { signedAuthEntry } = check(await varial.signAuthEntry(preimage, opts));
      if (!signedAuthEntry) throw new Error("Varial did not sign the approval.");
      return signedAuthEntry;
    },
  };
}
