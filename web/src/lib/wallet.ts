import freighter from "@stellar/freighter-api";
import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";

export type Wallet = {
  kind: "freighter" | "demo";
  address: string;
  signMessage(message: string): Promise<string>;
  signTransaction(xdr: string): Promise<{ signedTxXdr: string; signerAddress: string }>;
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

/** Say exactly which network to pick, using the names Freighter shows. */
export function wrongNetwork(current: string, wanted: string): string {
  const now = `Freighter is on ${NETWORK_NAMES[current] ?? current}.`;
  const target = NETWORK_NAMES[wanted];
  return target
    ? `${now} Open Freighter, switch the network to ${target}, then try again.`
    : `${now} This copy of Sellar runs on a private test network, so use a demo wallet instead.`;
}

export async function openFreighter(passphrase: string): Promise<Wallet> {
  const { isConnected } = await freighter.isConnected();
  if (!isConnected) throw new Error("Freighter isn't installed. Get it at freighter.app, then reload.");
  const { address } = check(await freighter.requestAccess());
  const network = check(await freighter.getNetworkDetails());
  if (network.networkPassphrase !== passphrase) {
    throw new Error(wrongNetwork(network.network, passphrase));
  }
  const opts = { networkPassphrase: passphrase, address };
  return {
    kind: "freighter",
    address,
    async signMessage(message) {
      const { signedMessage } = check(await freighter.signMessage(message, opts));
      if (!signedMessage) throw new Error("Freighter did not sign the message.");
      return typeof signedMessage === "string" ? signedMessage : base64(signedMessage);
    },
    async signTransaction(xdr) {
      return check(await freighter.signTransaction(xdr, opts));
    },
  };
}
