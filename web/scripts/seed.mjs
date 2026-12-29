// Adds demo businesses and products through the public API, signing in as each.
//   node scripts/seed.mjs local|testnet
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const API = process.env.API_URL ?? "http://localhost:5000";
const keys = JSON.parse(readFileSync(join(root, ".sellar", `${process.argv[2]}.json`), "utf8"));

async function call(path, method, body, token) {
  const response = await fetch(`${API}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response.json();
}
async function signIn(secret) {
  const pair = Keypair.fromSecret(secret);
  const { nonce, message } = await call("/auth/challenge", "POST", { address: pair.publicKey() });
  const signature = Buffer.from(pair.signMessage(message)).toString("base64");
  return (await call("/auth/verify", "POST", { nonce, signature })).token;
}

const people = {
  ama: { profile: { name: "Ama Mensah Trading", role: "buyer", country: "Ghana", city: "Accra", about: "Fabric and homeware shop in Makola." }, items: [] },
  chinedu: {
    profile: { name: "Okafor Textiles", role: "supplier", country: "Nigeria", city: "Lagos", about: "Wax print and lace wholesaler, Balogun Market." },
    items: [
      { title: "Ankara wax print, 6-yard pieces", description: "100% cotton, 44 inches wide. Assorted patterns, packed 20 pieces to a bale.", category: "Textiles", unit: "piece", unit_price: "14.50", min_quantity: 20, lead_days: 3 },
      { title: "Swiss voile lace", description: "Embroidered cotton voile, 5-yard cuts. White, cream and wine.", category: "Textiles", unit: "piece", unit_price: "32", min_quantity: 10, lead_days: 5 },
      { title: "Aso-oke strips, handwoven", description: "Handwoven in Iseyin. Sold by the yard, 14 inches wide.", category: "Textiles", unit: "yard", unit_price: "6.75", min_quantity: 50, lead_days: 10 },
    ],
  },
  abena: {
    profile: { name: "Tamale Shea Works", role: "supplier", country: "Ghana", city: "Tamale", about: "Women's cooperative processing shea in the Northern Region." },
    items: [
      { title: "Unrefined shea butter", description: "Grade A, cold-pressed, in 25 kg lined cartons.", category: "Beauty", unit: "carton", unit_price: "58", min_quantity: 5, lead_days: 4 },
      { title: "Dried hibiscus flowers", description: "Whole sobolo/zobo petals, sun-dried, 20 kg bags. Moisture under 12%.", category: "Food & Agro", unit: "bag", unit_price: "41.25", min_quantity: 4, lead_days: 6 },
    ],
  },
};
for (const [who, { profile, items }] of Object.entries(people)) {
  const token = await signIn(keys[who]);
  await call("/me", "PUT", profile, token);
  const { listings } = await call(`/suppliers/${Keypair.fromSecret(keys[who]).publicKey()}`, "GET");
  const have = new Set(listings.map((x) => x.title));
  for (const item of items) if (!have.has(item.title)) await call("/listings", "POST", item, token);
  console.log(`Seeded ${profile.name} (${items.length} products)`);
}
