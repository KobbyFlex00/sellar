// Shares the arbiter account between three people, so any two must agree before
// a disputed payment moves. The escrow contract doesn't change: Stellar checks
// the signatures. New deployments do this already. For an older one:
//   node scripts/arbiters.mjs local|testnet
// This takes effect at once for every site using that contract, and can only be
// changed again by two of the three.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BASE_FEE, Keypair, Operation, rpc, TransactionBuilder } from "@stellar/stellar-sdk";

export const NEEDED = 2;
export const NETWORKS = {
  local: {
    rpcUrl: "http://localhost:8000/rpc",
    friendbot: "http://localhost:8000/friendbot",
    passphrase: "Standalone Network ; February 2017",
  },
  testnet: {
    rpcUrl: "https://soroban-testnet.stellar.org",
    friendbot: "https://friendbot.stellar.org",
    passphrase: "Test SDF Network ; September 2015",
  },
};

/** Three keys, numbered in the order the website shows them. */
export function newArbiters() {
  return Array.from({ length: 3 }, () => Keypair.random())
    .sort((a, b) => (a.publicKey() < b.publicKey() ? -1 : 1))
    .map((pair) => pair.secret());
}

export const demoArbiters = (secrets) => secrets.map((secret, i) => ({
  label: `Arbiter ${i + 1}`, hint: "Settles disputes together with another arbiter", secret,
}));

export async function shareArbiter(net, arbiterSecret, secrets) {
  const server = new rpc.Server(net.rpcUrl, { allowHttp: net.rpcUrl.startsWith("http://localhost") });
  const arbiter = Keypair.fromSecret(arbiterSecret);
  if ((await server.getAccountEntry(arbiter.publicKey())).thresholds.value[0] === 0) {
    console.log("The arbiter account is already shared");
    return;
  }
  const members = secrets.map((s) => Keypair.fromSecret(s).publicKey());
  // Each arbiter pays the network fee when theirs is the deciding approval.
  for (const address of members) {
    if (await server.getAccount(address).catch(() => null)) continue;
    const response = await fetch(`${net.friendbot}?addr=${address}`);
    if (!response.ok) throw new Error(`Friendbot could not fund an arbiter: ${await response.text()}`);
  }
  const draft = new TransactionBuilder(await server.getAccount(arbiter.publicKey()), { fee: BASE_FEE, networkPassphrase: net.passphrase });
  for (const ed25519PublicKey of members) draft.addOperation(Operation.setOptions({ signer: { ed25519PublicKey, weight: 1 } }));
  // Last: the account's own key stops working, and everything needs two people.
  draft.addOperation(Operation.setOptions({ masterWeight: 0, lowThreshold: NEEDED, medThreshold: NEEDED, highThreshold: NEEDED }));
  const tx = draft.setTimeout(120).build();
  tx.sign(arbiter);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error("The network refused to share the arbiter account.");
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== "SUCCESS") throw new Error(`Sharing the arbiter account ended as ${done.status}`);
  console.log(`Arbiter account now needs ${NEEDED} of ${members.length} people`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const net = NETWORKS[process.argv[2]];
  if (!net) {
    console.error("Usage: node scripts/arbiters.mjs local|testnet");
    process.exit(1);
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const keyFile = join(root, ".sellar", `${process.argv[2]}.json`);
  const keys = JSON.parse(readFileSync(keyFile, "utf8"));
  keys.arbiters ??= newArbiters();
  // Saved first: once the account is shared, these are the only keys that work.
  writeFileSync(keyFile, JSON.stringify(keys, null, 2));
  await shareArbiter(net, keys.arbiter, keys.arbiters);
  // Swap the single arbiter for the three in any demo wallet list that has it.
  for (const name of ["web/.env.local", "web/.env.production"]) {
    const file = join(root, name);
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    const list = /^VITE_DEMO_WALLETS='(.*)'$/m.exec(text);
    if (!list || !list[1].includes(keys.arbiter)) continue;
    const wallets = [...JSON.parse(list[1]).filter((w) => w.secret !== keys.arbiter), ...demoArbiters(keys.arbiters)];
    writeFileSync(file, text.replace(list[0], () => `VITE_DEMO_WALLETS='${JSON.stringify(wallets)}'`));
    console.log(`Updated the demo wallets in ${name}`);
  }
}
