// Runs real trades through the API and contract on a test network, including the
// time-based rules. Needs the API running. Each scenario has its own
// new buyer and supplier, so they all run at once without affecting each other.
//   node scripts/e2e.mjs local|testnet
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { contract, Keypair } from "@stellar/stellar-sdk";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const network = process.argv[2] ?? "local";
// Testnet confirms a transaction in about 5 seconds, so its deadlines need more room.
const { friendbot, deadline } = {
  local: { friendbot: "http://localhost:8000/friendbot", deadline: 25 },
  testnet: { friendbot: "https://friendbot.stellar.org", deadline: 60 },
}[network];
const keys = JSON.parse(readFileSync(join(root, ".sellar", `${network}.json`), "utf8"));
const API = `${process.env.API_URL ?? "http://localhost:5000"}/api`;
const config = await (await fetch(`${API}/config`)).json();
assert.equal(config.network, network, `The API is running on ${config.network}, not ${network}`);

async function call(path, method = "GET", body, token, expected) {
  const r = await fetch(API + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  if (expected) return assert.equal(r.status, expected, `${method} ${path}`);
  assert.ok(r.ok, `${method} ${path}: ${r.status}`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

async function person(pair) {
  const { signTransaction } = contract.basicNodeSigner(pair, config.passphrase);
  const common = {
    rpcUrl: config.rpc_url, networkPassphrase: config.passphrase, allowHttp: true,
    publicKey: pair.publicKey(), signTransaction,
  };
  const { nonce, message } = await call("/auth/challenge", "POST", { address: pair.publicKey() });
  const signature = Buffer.from(pair.signMessage(message)).toString("base64");
  const { token } = await call("/auth/verify", "POST", { nonce, signature });
  return {
    address: pair.publicKey(), token,
    escrow: await contract.Client.from({ ...common, contractId: config.escrow_id }),
    money: await contract.Client.from({ ...common, contractId: config.token_id }),
  };
}

async function send(pending) {
  const tx = await pending;
  if (tx.simulation?.error) throw new Error(tx.simulation.error);
  const sent = await tx.signAndSend();
  assert.equal(sent.getTransactionResponse?.status, "SUCCESS", `${tx.options.method} failed on the network`);
  const { result } = sent;
  return result?.unwrap ? result.unwrap() : result;
}
const refused = (pending, code) => assert.rejects(send(pending), new RegExp(`#${code}\\b`));
const balance = async (p) => (await p.money.balance({ id: p.address })).result;
const sha = (text) => createHash("sha256").update(text).digest();
const wait = (s) => new Promise((r) => setTimeout(r, s * 1000));

async function trader(role) {
  const pair = Keypair.random();
  const funded = await fetch(`${friendbot}?addr=${pair.publicKey()}`);
  assert.ok(funded.ok, "Friendbot refused");
  const who = await person(pair);
  await call("/me", "PUT", { name: `Test ${role}`, role, country: "Ghana", city: "Accra" }, who.token);
  return who;
}

/** A buyer with money, a supplier with a $14.50 product, and helpers for both. */
async function market() {
  const [ama, chinedu] = await Promise.all([trader("buyer"), trader("supplier")]);
  await send(ama.money.faucet({ to: ama.address }));
  const listing = await call("/listings", "POST", {
    title: "End-to-end test cloth", description: "Test", category: "Textiles", unit: "piece",
    unit_price: "14.50", min_quantity: 20, lead_days: 3,
  }, chinedu.token);

  async function buy() {
    const draft = await call("/terms", "POST", {
      listing_id: listing.id, quantity: 20, delivery_days: 5, inspection_days: 2, deliver_to: "Makola Market, Accra",
    }, ama.token);
    assert.equal(sha(draft.document).toString("hex"), draft.terms_hash);
    return Number(await send(ama.escrow.create_order({
      buyer: ama.address, supplier: draft.supplier, amount: BigInt(draft.amount),
      terms_hash: Buffer.from(draft.terms_hash, "hex"), deliver_by: BigInt(draft.deliver_by),
      inspection_secs: BigInt(draft.inspection_secs),
    })));
  }
  async function ship(id) {
    await send(chinedu.escrow.accept({ id: BigInt(id) }));
    const s = await call(`/orders/${id}/shipment`, "POST", { carrier: "GUO Transport", tracking: `GUO-${id}` }, chinedu.token);
    await send(chinedu.escrow.ship({ id: BigInt(id), shipment_hash: Buffer.from(s.shipment_hash, "hex") }));
  }
  const close = () => call(`/listings/${listing.id}`, "DELETE", null, chinedu.token);
  return { ama, chinedu, buy, ship, close };
}
// The website asks for this after every action, as the API may otherwise be seconds behind.
const sync = (who) => call("/sync", "POST", null, who.token);
const statusOf = async (id, who) => (await sync(who), (await call(`/orders/${id}`, "GET", null, who.token)).status);

async function fullTrade({ ama, chinedu, buy, ship }) {
  const [b0, s0] = [await balance(ama), await balance(chinedu)];
  const id = await buy();
  assert.equal(await statusOf(id, chinedu), "Funded");
  await ship(id);
  await refused(chinedu.escrow.claim({ id: BigInt(id) }), 8);
  await send(ama.escrow.confirm_delivery({ id: BigInt(id) }));
  await sync(ama);
  const order = await call(`/orders/${id}`, "GET", null, ama.token);
  assert.equal(order.status, "Released");
  assert.deepEqual(order.events.map((e) => e.status), ["Funded", "Accepted", "Shipped", "Released"]);
  assert.equal(b0 - (await balance(ama)), 2_900_000_000n);
  assert.equal((await balance(chinedu)) - s0, 2_871_000_000n);
  await call(`/receipts/${id}/${order.receipt_key}`);
  await call(`/receipts/${id}/nope`, "GET", null, null, 404);
  console.log("PASS full trade: $290.00 locked, supplier got $287.10 after the 1% fee");
}
async function cancelled({ ama, buy }) {
  const before = await balance(ama);
  await send(ama.escrow.cancel({ caller: ama.address, id: BigInt(await buy()) }));
  assert.equal(await balance(ama), before);
  console.log("PASS cancel before acceptance refunds in full");
}
async function disputed({ ama, buy, ship }) {
  const arbiter = await person(Keypair.fromSecret(keys.arbiter));
  const before = await balance(ama);
  const id = await buy();
  await ship(id);
  await send(ama.escrow.dispute({ caller: ama.address, id: BigInt(id) }));
  await call(`/orders/${id}/statements`, "POST", { text: "Four pieces were water damaged." }, ama.token);
  await sync(ama);
  const seen = await call(`/orders/${id}`, "GET", null, arbiter.token);
  assert.equal(seen.statements.length, 1);
  await send(arbiter.escrow.resolve({ id: BigInt(id), to_buyer: 580_000_000n }));
  assert.equal(before - (await balance(ama)), 2_320_000_000n);
  assert.equal(await statusOf(id, ama), "Resolved");
  console.log("PASS dispute: arbiter returned $58.00 of $290.00");
}
async function deadlines({ ama, chinedu }) {
  let orders = 0;
  // Short deadlines, placed directly on the contract, to exercise the clock.
  const place = async (secs) => Number(await send(ama.escrow.create_order({
    buyer: ama.address, supplier: chinedu.address, amount: 10_000_000n, terms_hash: sha(`clock ${ama.address} ${orders++}`),
    deliver_by: BigInt(Math.floor(Date.now() / 1000) + secs), inspection_secs: 0n,
  })));
  const late = await place(deadline);
  await send(chinedu.escrow.accept({ id: BigInt(late) }));
  await refused(ama.escrow.refund_expired({ id: BigInt(late) }), 8);
  const silent = await place(deadline);
  await send(chinedu.escrow.accept({ id: BigInt(silent) }));
  await send(chinedu.escrow.ship({ id: BigInt(silent), shipment_hash: sha("s") }));
  await wait(deadline + 3);
  await send(ama.escrow.refund_expired({ id: BigInt(late) }));
  await send(chinedu.escrow.claim({ id: BigInt(silent) }));
  assert.equal(await statusOf(late, ama), "Refunded");
  assert.equal(await statusOf(silent, ama), "Released");
  console.log("PASS deadlines: missed shipment refunded, silent buyer's order claimed");
}

const results = await Promise.allSettled(
  [fullTrade, cancelled, disputed, deadlines].map(async (scenario) => {
    const place = await market();
    try {
      await scenario(place);
    } catch (error) {
      console.error(`FAIL ${scenario.name}:`, error);
      throw error;
    } finally {
      await place.close();
    }
  }),
);
const failed = results.filter((r) => r.status === "rejected").length;
console.log(failed ? `${failed} of ${results.length} scenarios failed.` : "All trades behaved as designed.");
process.exit(failed ? 1 : 0);
