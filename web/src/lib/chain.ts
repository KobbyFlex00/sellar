import { contract } from "@stellar/stellar-sdk";
import type { Config, Draft, Status } from "./api";
import { fromHex, toHex } from "./hash";
import type { Wallet } from "./wallet";

export const STATUSES: Status[] = [
  "Funded", "Accepted", "Shipped", "Disputed", "Released", "Refunded", "Resolved",
];

export type ChainOrder = {
  status: Status;
  buyer: string;
  supplier: string;
  amount: bigint;
  terms_hash: string;
  shipment_hash: string | null;
  paid_supplier: bigint;
  paid_buyer: bigint;
  paid_fee: bigint;
};

const CONTRACT_ERRORS: Record<number, string> = {
  1: "That order doesn't exist on the network.",
  2: "This order has already moved on. Refresh to see its latest status.",
  3: "Only the buyer or supplier on this order can do that.",
  4: "That amount isn't allowed.",
  5: "The delivery deadline isn't allowed. Create the order again.",
  6: "The buyer, supplier and arbiter must be different people.",
  8: "It's too early for that. The deadline hasn't passed yet.",
  9: "The delivery deadline has passed.",
  10: "This wallet doesn't have enough money for this.", // stablecoin contracts
  20: "This order has already been placed. Look for it in your trades.",
  101: "There isn't enough money in this account.",
};

export function explain(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = /Error\(Contract, #(\d+)\)/.exec(message);
  if (code && CONTRACT_ERRORS[Number(code[1])]) return CONTRACT_ERRORS[Number(code[1])];
  if (/account not found/i.test(message)) {
    return "This wallet isn't active yet. Use \"Get test money\" to set it up.";
  }
  if (/TRY_AGAIN_LATER/.test(message)) return "The network is still processing your last transaction. Wait a few seconds and try again.";
  if (/declined|rejected|denied/i.test(message)) return "You declined the request in your wallet. Nothing was sent.";
  if (/failed to fetch|network ?error/i.test(message)) return "Can't reach the Stellar network. Try again in a moment.";
  return message.split("\n")[0].slice(0, 200);
}

// Method names come from the contract's own on-chain interface.
type Methods = Record<string, (args?: object) => Promise<contract.AssembledTransaction<any>>>;
const clients = new Map<string, Promise<Methods>>();

function client(config: Config, contractId: string, wallet?: Wallet): Promise<Methods> {
  const key = `${contractId}:${wallet?.kind}:${wallet?.address}`;
  let found = clients.get(key);
  if (!found) {
    found = contract.Client.from({
      contractId,
      rpcUrl: config.rpc_url,
      networkPassphrase: config.passphrase,
      allowHttp: config.rpc_url.startsWith("http://localhost"),
      publicKey: wallet?.address,
      signTransaction: wallet?.signTransaction,
    }) as unknown as Promise<Methods>;
    found.catch(() => clients.delete(key)); // let the next call retry
    clients.set(key, found);
  }
  return found;
}

function unwrap(value: any): any {
  return value && typeof value.unwrap === "function" ? value.unwrap() : value;
}

/** Sign, submit and wait until the network has confirmed it. */
async function send(config: Config, wallet: Wallet, contractId: string, method: string, args: object) {
  const methods = await client(config, contractId, wallet);
  const tx = await methods[method](args);
  if (tx.simulation && "error" in tx.simulation) throw new Error(tx.simulation.error);
  const sent = await tx.signAndSend();
  // The network can still refuse a signed transaction. Nothing changes when it does.
  if (sent.getTransactionResponse?.status === "FAILED") {
    throw new Error("The network couldn't complete this, so no money moved. Please try again.");
  }
  return unwrap(sent.result);
}

export async function balance(config: Config, address: string): Promise<bigint> {
  const token = await client(config, config.token_id);
  return (await token.balance({ id: address })).result;
}

export async function getTestMoney(config: Config, wallet: Wallet) {
  // Friendbot creates the account and pays its fees. It refuses repeat calls,
  // which is fine: the account already exists then.
  const friendbot =
    config.network === "local" ? "http://localhost:8000/friendbot" : "https://friendbot.stellar.org";
  await fetch(`${friendbot}?addr=${wallet.address}`).catch(() => undefined);
  await send(config, wallet, config.token_id, "faucet", { to: wallet.address });
}

export async function readOrder(config: Config, id: number): Promise<ChainOrder> {
  const escrow = await client(config, config.escrow_id);
  const o = unwrap((await escrow.get_order({ id: BigInt(id) })).result);
  return {
    status: STATUSES[Number(o.status)],
    buyer: o.buyer,
    supplier: o.supplier,
    amount: o.amount,
    terms_hash: toHex(o.terms_hash),
    shipment_hash: o.shipment_hash ? toHex(o.shipment_hash) : null,
    paid_supplier: o.paid_supplier,
    paid_buyer: o.paid_buyer,
    paid_fee: o.paid_fee,
  };
}

export async function createOrder(config: Config, wallet: Wallet, draft: Draft): Promise<number> {
  const id = await send(config, wallet, config.escrow_id, "create_order", {
    buyer: wallet.address,
    supplier: draft.supplier,
    amount: BigInt(draft.amount),
    terms_hash: fromHex(draft.terms_hash),
    deliver_by: BigInt(draft.deliver_by),
    inspection_secs: BigInt(draft.inspection_secs),
  });
  return Number(id);
}

export type Action =
  | "accept" | "cancel" | "ship" | "confirm_delivery" | "refund_expired" | "claim" | "dispute" | "resolve";

export async function act(
  config: Config,
  wallet: Wallet,
  action: Action,
  id: number,
  extra: { shipment_hash?: string; to_buyer?: bigint } = {},
) {
  const args: Record<string, unknown> = { id: BigInt(id) };
  if (action === "cancel" || action === "dispute") args.caller = wallet.address;
  if (action === "ship") args.shipment_hash = fromHex(extra.shipment_hash!);
  if (action === "resolve") args.to_buyer = extra.to_buyer;
  await send(config, wallet, config.escrow_id, action, args);
}
