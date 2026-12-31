// Settling a dispute when several arbiters must agree. The arbiter account needs
// more than one signature, so each arbiter signs the exact same split and Stellar
// itself refuses the payout until there are enough. Sellar's server only passes
// signatures along: it can't add one, or change what was signed.
import {
  Address, BASE_FEE, hash, Keypair, nativeToScVal, Operation, rpc, StrKey, TransactionBuilder, xdr,
} from "@stellar/stellar-sdk";
import type { Config, Decision } from "./api";
import type { Wallet } from "./wallet";

/** About a week at five seconds a ledger. After that the signatures stop working. */
const VALID_LEDGERS = 120_960;

type Split = Pick<Decision, "to_buyer" | "nonce" | "expires_ledger">;
export type Proposal = Split & { signatures: { author: string; signature: string }[] };

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const base64 = (data: Uint8Array) => btoa(String.fromCharCode(...data));

function call(orderId: number, split: Split) {
  return [
    nativeToScVal(BigInt(orderId), { type: "u64" }),
    nativeToScVal(BigInt(split.to_buyer), { type: "i128" }),
  ];
}

/** Always built here from the order and amount on screen, never taken from the server. */
function invocation(config: Config, orderId: number, split: Split) {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(config.escrow_id).toScAddress(),
        functionName: "resolve",
        args: call(orderId, split),
      }),
    ),
    subInvocations: [],
  });
}

export function toSign(config: Config, orderId: number, split: Split): Uint8Array {
  return xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(config.passphrase),
      nonce: BigInt(split.nonce),
      signatureExpirationLedger: split.expires_ledger,
      invocation: invocation(config, orderId, split),
    }),
  ).toXdr();
}

function genuine(config: Config, orderId: number, split: Split, author: string, signature: string): boolean {
  try {
    return Keypair.fromPublicKey(author).verify(hash(toSign(config, orderId, split)), bytes(signature));
  } catch {
    return false;
  }
}

/** Splits on the table, counting only real signatures from current arbiters. */
export function proposals(config: Config, orderId: number, decisions: Decision[]): Proposal[] {
  const found = new Map<string, Proposal>();
  for (const { author, signature, to_buyer, nonce, expires_ledger } of decisions) {
    const split = { to_buyer, nonce, expires_ledger };
    if (!config.arbiters.includes(author) || !genuine(config, orderId, split, author, signature)) continue;
    const key = `${to_buyer}:${nonce}:${expires_ledger}`;
    const proposal = found.get(key) ?? { ...split, signatures: [] };
    if (!proposal.signatures.some((s) => s.author === author)) proposal.signatures.push({ author, signature });
    found.set(key, proposal);
  }
  return [...found.values()];
}

/** Sign a split. Leave out `proposal` to start a new one. */
export async function approve(
  config: Config, wallet: Wallet, orderId: number, toBuyer: bigint, proposal?: Proposal,
): Promise<{ mine: Split & { signature: string }; all: Proposal }> {
  if (!wallet.signAuth) throw new Error("This wallet can't approve disputes. Use the Varial browser extension.");
  let split: Split;
  if (proposal) {
    split = { to_buyer: proposal.to_buyer, nonce: proposal.nonce, expires_ledger: proposal.expires_ledger };
  } else {
    const { sequence } = await server(config).getLatestLedger();
    split = {
      to_buyer: toBuyer.toString(),
      nonce: BigInt.asIntN(64, crypto.getRandomValues(new BigUint64Array(1))[0]).toString(),
      expires_ledger: sequence + VALID_LEDGERS,
    };
  }
  const signature = await wallet.signAuth(base64(toSign(config, orderId, split)));
  if (!genuine(config, orderId, split, wallet.address, signature)) throw new Error("The wallet's signature doesn't match this split. Nothing was sent.");
  const others = (proposal?.signatures ?? []).filter((s) => s.author !== wallet.address);
  return { mine: { ...split, signature }, all: { ...split, signatures: [...others, { author: wallet.address, signature }] } };
}

const server = (config: Config) => new rpc.Server(config.rpc_url, { allowHttp: config.rpc_url.startsWith("http://localhost") });

/** Send a split with enough signatures. The network checks each one again. */
export async function settle(config: Config, wallet: Wallet, orderId: number, proposal: Proposal): Promise<void> {
  const rpcServer = server(config);
  const signatures = proposal.signatures
    .map((s) => ({ key: StrKey.decodeEd25519PublicKey(s.author), signature: bytes(s.signature) }))
    // Stellar requires signatures in key order.
    .sort((a, b) => { const i = a.key.findIndex((byte, n) => byte !== b.key[n]); return a.key[i] - b.key[i]; })
    .map((s) => nativeToScVal(
      { public_key: s.key, signature: s.signature },
      { type: { public_key: ["symbol", null], signature: ["symbol", null] } },
    ));
  const auth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
      address: new Address(config.arbiter).toScAddress(),
      nonce: BigInt(proposal.nonce),
      signatureExpirationLedger: proposal.expires_ledger,
      signature: xdr.ScVal.scvVec(signatures),
    })),
    rootInvocation: invocation(config, orderId, proposal),
  });
  const draft = new TransactionBuilder(await rpcServer.getAccount(wallet.address), { fee: BASE_FEE, networkPassphrase: config.passphrase })
    .addOperation(Operation.invokeContractFunction({
      contract: config.escrow_id, function: "resolve", args: call(orderId, proposal), auth: [auth],
    }))
    .setTimeout(120)
    .build();
  const ready = await rpcServer.prepareTransaction(draft);
  const { signedTxXdr } = await wallet.signTransaction(ready.toXDR());
  const sent = await rpcServer.sendTransaction(TransactionBuilder.fromXDR(signedTxXdr, config.passphrase));
  if (sent.status === "TRY_AGAIN_LATER") throw new Error("TRY_AGAIN_LATER");
  if (sent.status === "ERROR") throw new Error("The network couldn't complete this, so no money moved. Please try again.");
  const done = await rpcServer.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status === "FAILED") throw new Error("The network couldn't complete this, so no money moved. Please try again.");
  if (done.status !== "SUCCESS") throw new Error("The network hasn't confirmed this yet. Refresh in a minute to see the result.");
}
