// Four trades between countries with email accounts, all at once: pay in, order,
// deliver or refund, cash out. Uses the API on this
// computer, or the one in API_URL.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { contract } from "@stellar/stellar-sdk";

const API = (process.env.API_URL ?? "http://localhost:5000") + "/api";
const call = async (path, method = "GET", body, token) => {
  const r = await fetch(API + path, { method, headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  const t = await r.text(); assert.ok(r.ok, `${method} ${path} ${r.status} ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null;
};
const config = await call("/config");
const run = randomUUID().slice(0, 6); let n = 0;
async function person(name, role, country) {
  const email = `${name}-${run}-${n++}@example.com`;
  const device = createHash("sha256").update(email).digest("hex");
  const { test_code } = await call("/auth/email", "POST", { email, device });
  const { token, address } = await call("/auth/email/verify", "POST", { email, device, code: test_code });
  await call("/me", "PUT", { name, role, country, city: "Test", about: "" }, token);
  const common = { rpcUrl: config.rpc_url, networkPassphrase: config.passphrase, publicKey: address,
    signTransaction: async (xdr) => ({ signedTxXdr: (await call("/account/sign", "POST", { xdr }, token)).xdr, signerAddress: address }) };
  return { token, address, escrow: await contract.Client.from({ ...common, contractId: config.escrow_id }), money: await contract.Client.from({ ...common, contractId: config.token_id }) };
}
const send = async (p) => { const tx = await p; if (tx.simulation?.error) throw new Error(tx.simulation.error); const s = await tx.signAndSend(); assert.equal(s.getTransactionResponse?.status, "SUCCESS"); return s.result?.unwrap ? s.result.unwrap() : s.result; };
const pay = async (who, kind, amount) => {
  const q = await call(`/payments/quote?kind=${kind}&amount=${amount}`, "GET", undefined, who.token);
  const p = await call("/payments", "POST", { id: randomUUID(), kind, amount: q.amount, local_amount: q.local_amount, method: q.methods[0] }, who.token);
  assert.equal(p.status, "done"); return `${p.currency} ${p.local_amount} by ${p.method}`;
};
const bal = async (w) => (await w.money.balance({ id: w.address })).result;
// The same small photo that e2e.mjs uploads.
const JPEG = Buffer.from(/JPEG = Buffer.from\("([^"]+)/.exec(readFileSync(new URL("e2e.mjs", import.meta.url), "utf8"))[1], "base64");
async function trade(from, to, refund) {
  const t0 = Date.now();
  const [buyer, seller] = await Promise.all([person("buyer" + from.replace(/\W/g, ""), "buyer", from), person("seller" + to.replace(/\W/g, ""), "supplier", to)]);
  const up = await fetch(API + "/photos", { method: "POST", headers: { "Content-Type": "image/jpeg", Authorization: `Bearer ${seller.token}` }, body: JPEG });
  const { hash } = await up.json();
  const item = await call("/listings", "POST", { title: "Test goods " + run, description: "Test", category: "Home", unit: "piece", unit_price: "12.50", min_quantity: 1, lead_days: 1, photos: [hash] }, seller.token);
  try {
    const d = await call("/terms", "POST", { listing_id: item.id, quantity: 8, delivery_days: 2, inspection_days: 1, deliver_to: "Shop", notes: "" }, buyer.token);
    const paid = await pay(buyer, "in", d.amount);
    assert.equal(await bal(buyer), 1000000000n);
    const id = await send(buyer.escrow.create_order({ buyer: buyer.address, supplier: seller.address, amount: BigInt(d.amount), terms_hash: Buffer.from(d.terms_hash, "hex"), deliver_by: BigInt(d.deliver_by), inspection_secs: BigInt(d.inspection_secs) }));
    assert.equal(await bal(buyer), 0n);
    let got;
    if (refund) { await send(seller.escrow.cancel({ id, caller: seller.address })); assert.equal(await bal(buyer), 1000000000n); got = "refund " + await pay(buyer, "out", "1000000000"); }
    else {
      await send(seller.escrow.accept({ id }));
      await send(seller.escrow.ship({ id, shipment_hash: createHash("sha256").update("x").digest() }));
      await send(buyer.escrow.confirm_delivery({ id }));
      assert.equal(await bal(seller), 990000000n); got = await pay(seller, "out", "990000000"); assert.equal(await bal(seller), 0n);
    }
    console.log(`${from} -> ${to}: ${paid}; ${got}; ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  } finally { await call(`/listings/${item.id}`, "DELETE", undefined, seller.token); }
}
const all = await Promise.allSettled([trade("Ghana", "Nigeria"), trade("Ghana", "China"), trade("United States", "Ivory Coast"), trade("United Kingdom", "Ghana", true)]);
for (const r of all) if (r.status === "rejected") { console.error(r.reason); process.exitCode = 1; }
