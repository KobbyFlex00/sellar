// Deploys both contracts to a TEST network and writes the settings files.
//   node scripts/deploy.mjs local|testnet
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BASE_FEE, contract, hash, Keypair, Operation, rpc, TransactionBuilder } from "@stellar/stellar-sdk";

const NETWORKS = {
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
const FEE_BPS = 100;

const name = process.argv[2];
const net = NETWORKS[name];
if (!net) {
  console.error("Usage: node scripts/deploy.mjs local|testnet");
  process.exit(1);
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const wasmDir = process.env.WASM_DIR ?? join(root, "target/wasm32v1-none/release");
const server = new rpc.Server(net.rpcUrl, { allowHttp: name === "local" });

// Demo keys are generated once per network and kept out of git.
const keyFile = join(root, ".sellar", `${name}.json`);
const people = ["deployer", "fees", "arbiter", "ama", "chinedu", "abena"];
const keys = existsSync(keyFile)
  ? JSON.parse(readFileSync(keyFile, "utf8"))
  : Object.fromEntries(people.map((p) => [p, Keypair.random().secret()]));
mkdirSync(dirname(keyFile), { recursive: true });
writeFileSync(keyFile, JSON.stringify(keys, null, 2), { mode: 0o600 });
const pair = (who) => Keypair.fromSecret(keys[who]);

for (const who of people) {
  const address = pair(who).publicKey();
  if (await server.getAccount(address).catch(() => null)) continue;
  const response = await fetch(`${net.friendbot}?addr=${address}`);
  if (!response.ok) throw new Error(`Friendbot could not fund ${who}: ${await response.text()}`);
  console.log(`Funded ${who}`);
}

const deployer = pair("deployer");
const signer = contract.basicNodeSigner(deployer, net.passphrase);
const options = {
  rpcUrl: net.rpcUrl,
  networkPassphrase: net.passphrase,
  allowHttp: name === "local",
  publicKey: deployer.publicKey(),
  signTransaction: signer.signTransaction,
};

async function upload(file) {
  const wasm = readFileSync(join(wasmDir, file));
  const account = await server.getAccount(deployer.publicKey());
  const draft = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: net.passphrase })
    .addOperation(Operation.uploadContractWasm({ wasm }))
    .setTimeout(120)
    .build();
  const tx = await server.prepareTransaction(draft);
  tx.sign(deployer);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`Upload of ${file} was refused`);
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== "SUCCESS") throw new Error(`Upload of ${file} ended as ${done.status}`);
  console.log(`Uploaded ${file} (${(wasm.length / 1024).toFixed(1)} KB)`);
  return hash(wasm);
}

async function create(wasmHash, args) {
  const tx = await contract.Client.deploy(args, { ...options, wasmHash });
  const { result } = await tx.signAndSend();
  return result.options.contractId;
}

const tokenId = await create(await upload("sellar_test_token.wasm"), null);
const escrowHash = await upload("sellar_escrow.wasm");
const startLedger = (await server.getLatestLedger()).sequence;
const escrowId = await create(escrowHash, {
  token: tokenId,
  arbiter: pair("arbiter").publicKey(),
  fee_recipient: pair("fees").publicKey(),
  fee_bps: FEE_BPS,
});

// On Windows, Python loses about two seconds per request looking up "localhost".
const settings = `STELLAR_NETWORK=${name}
STELLAR_RPC_URL=${net.rpcUrl.replace("localhost", "127.0.0.1")}
STELLAR_PUBLIC_RPC_URL=${net.rpcUrl}
STELLAR_PASSPHRASE=${net.passphrase}
ESCROW_CONTRACT_ID=${escrowId}
TOKEN_CONTRACT_ID=${tokenId}
ESCROW_START_LEDGER=${startLedger}
`;
// Each contract gets its own database, so old orders never mix with new ones.
writeFileSync(join(root, "api/.env"), `${settings}DATABASE_URL=postgresql://sellar:sellar@127.0.0.1:5433/sellar_${escrowId.slice(0, 8).toLowerCase()}
WEB_ORIGINS=http://localhost:5173
`);
const demo = [
  { label: "Ama Mensah", hint: "Buyer in Accra, Ghana", secret: keys.ama },
  { label: "Chinedu Okafor", hint: "Supplier in Lagos, Nigeria", secret: keys.chinedu },
  { label: "Abena Yakubu", hint: "Supplier in Tamale, Ghana", secret: keys.abena },
  { label: "Sellar arbiter", hint: "Decides disputes", secret: keys.arbiter },
];
// Public, like every WalletConnect project ID. Replace it with your own.
const walletConnect = "VITE_WALLETCONNECT_ID=f5193b13c9ebb147f22941eefaa87883";
writeFileSync(join(root, "web/.env.local"), `VITE_API_URL=http://localhost:5000
${walletConnect}
VITE_DEMO_WALLETS='${JSON.stringify(demo)}'
`);
if (name === "testnet") {
  // Used by the hosted site. The demo wallets are public on purpose: anyone who
  // opens the page can use them, so they must only ever hold test money.
  writeFileSync(join(root, "api/testnet.env"), `# Public settings, written by web/scripts/deploy.mjs. No secrets.\n${settings}`);
  writeFileSync(join(root, "web/.env.production"), `# Written by web/scripts/deploy.mjs. These demo keys are public on purpose:
# they are throwaway Testnet wallets. Never put real funds in them.
VITE_API_URL=
${walletConnect}
VITE_DEMO_WALLETS='${JSON.stringify(demo)}'
`);
}
console.log(`\nToken   ${tokenId}\nEscrow  ${escrowId}\nWrote the settings files`);
