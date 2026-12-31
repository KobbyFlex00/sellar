import { describe, expect, it, vi } from "vitest";
import type { Config, Status, Terms } from "./api";
import { caseFacts } from "./case";
import { fromHex, sha256Hex, toHex } from "./hash";
import { formatMoney, parseMoney } from "./money";
import { about, formatLocal, guessCountry } from "./currency";
import { hash, Keypair } from "@stellar/stellar-sdk";
import { proposals, toSign } from "./approvals";
import { trackingLink } from "./tracking";
import { actionsFor, deadlineFor, findMismatch, needsAttention, roleOf, timeLeft } from "./trade";
import { onPhone, wrongNetwork } from "./wallet";
import { varialLink } from "./walletconnect";

describe("money", () => {
  it("parses exactly, without floats", () => {
    expect(parseMoney("0.1")).toBe(1_000_000n);
    expect(parseMoney("1234.5")).toBe(12_345_000_000n);
    for (const bad of ["", "-1", "1.", ".5", "1e3", "1,000", "0.12345678", "abc"]) {
      expect(parseMoney(bad), bad).toBeNull();
    }
  });
  it("formats without hiding small amounts", () => {
    expect(formatMoney(12_345_000_000n)).toBe("$1,234.50");
    expect(formatMoney("0")).toBe("$0.00");
    expect(formatMoney(1n)).toBe("$0.0000001");
    expect(formatMoney(10_000_000_000_000n)).toBe("$1,000,000.00");
  });
});

describe("hash", () => {
  it("matches the published SHA-256 vector and round-trips hex", async () => {
    const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    expect(await sha256Hex("abc")).toBe(abc);
    expect(toHex(fromHex(abc))).toBe(abc);
    expect(() => fromHex("xyz")).toThrow();
  });
});

describe("trade rules", () => {
  const at = (status: Status) => ({ status, deliver_by: 1000, inspection_secs: 100 });
  it("follows the contract's deadlines exactly", () => {
    expect(actionsFor(at("Funded"), "supplier", 1000)).toEqual(["accept", "cancel"]);
    expect(actionsFor(at("Funded"), "supplier", 1001)).toEqual(["cancel"]);
    expect(actionsFor(at("Accepted"), "buyer", 1000)).toEqual([]);
    expect(actionsFor(at("Accepted"), "buyer", 1001)).toEqual(["refund_expired"]);
    expect(actionsFor(at("Shipped"), "supplier", 1100)).toEqual(["dispute"]);
    expect(actionsFor(at("Shipped"), "supplier", 1101)).toEqual(["claim", "dispute"]);
  });
  it("offers nothing to outsiders or on closed orders", () => {
    for (const s of ["Funded", "Accepted", "Shipped", "Disputed"] as Status[])
      expect(actionsFor(at(s), "viewer", 5000)).toEqual([]);
    for (const s of ["Released", "Refunded", "Resolved"] as Status[])
      for (const r of ["buyer", "supplier", "arbiter"] as const) expect(actionsFor(at(s), r, 5000)).toEqual([]);
  });
  it("flags only the person who has to act", () => {
    expect(needsAttention(at("Funded"), "supplier", 0)).toBe(true);
    expect(needsAttention(at("Funded"), "buyer", 0)).toBe(false);
  });
  it("identifies roles", () => {
    expect(roleOf({ buyer: "A", supplier: "B" }, "B", ["C", "D"])).toBe("supplier");
    expect(roleOf({ buyer: "A", supplier: "B" }, null, ["C", "D"])).toBe("viewer");
    expect(roleOf({ buyer: "A", supplier: "B" }, "D", ["C", "D"])).toBe("arbiter");
    expect(roleOf({ buyer: "A", supplier: "B" }, "A", ["A", "D"])).toBe("buyer");
  });
});

describe("findMismatch", () => {
  const asked = { buyer: "A", supplier: "B", quantity: 5, total: 50n, inspectionDays: 2, photos: ["p1"] };
  const draft = { amount: "50", supplier: "B", deliver_by: 1_800_000_000, inspection_secs: 172_800 };
  const terms = {
    buyer: { address: "A" }, supplier: { address: "B" }, quantity: 5, inspection_days: 2, photos: ["p1"],
    deliver_by: new Date(1_800_000_000_000).toISOString(),
  } as Terms;
  it("passes honest terms and catches a tampered price, payee or photo", () => {
    expect(findMismatch(terms, draft, asked)).toBeNull();
    expect(findMismatch(terms, { ...draft, amount: "51" }, asked)).toBe("price");
    expect(findMismatch(terms, { ...draft, supplier: "X" }, asked)).toBe("supplier");
    expect(findMismatch(terms, { ...draft, deliver_by: 1 }, asked)).toBe("deadline");
    expect(findMismatch({ ...terms, photos: ["swapped"] }, draft, asked)).toBe("set of photos");
  });
});

describe("onPhone", () => {
  it("spots phones and Varial's in-app browser, but not computers", () => {
    const desktop = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0";
    expect(onPhone(desktop)).toBe(false);
    expect(onPhone("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)")).toBe(true);
    vi.stubGlobal("stellar", { provider: "freighter", platform: "mobile" });
    expect(onPhone(desktop)).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe("varialLink", () => {
  it("keeps the whole connection code when Varial reads it back", () => {
    const uri = "wc:abc@2?expiryTimestamp=1&relay-protocol=irn&symKey=0e39";
    const link = varialLink(uri);
    expect(link.startsWith("freighterwallet://wc-redirect?uri=")).toBe(true);
    expect(decodeURIComponent(new URL(link).search.split("uri=")[1])).toBe(uri); // as the app does it
  });
});

describe("wrongNetwork", () => {
  it("names the network to switch to", () => {
    expect(wrongNetwork("PUBLIC", "Test SDF Network ; September 2015"))
      .toBe("Varial is on Main Net. Open Varial, switch the network to Test Net, then try again.");
    expect(wrongNetwork("TESTNET", "Standalone Network ; February 2017")).toContain("demo wallet");
  });
});

describe("caseFacts", () => {
  const event = (status: Status, at: string) => ({ status, at, tx_hash: "", ledger: 1 });
  const bare = {
    buyer: "B", supplier: "S", deliver_by: 1_800_000_000, document: JSON.stringify({ photos: [] }),
    shipment: JSON.stringify({ carrier: "GUO", tracking: "A1", note: "" }),
    events: [event("Shipped", "2026-12-30T08:15:47Z"), event("Disputed", "2026-12-30T08:16:17Z")],
    evidence: [], statements: [],
  };
  const texts = (kind: string, order: typeof bare | object) =>
    caseFacts({ ...bare, ...order }).filter((f) => f.kind === kind).map((f) => f.text).join(" ");

  it("lists everything that is missing from a bare dispute", () => {
    const missing = texts("Missing", {});
    for (const gap of ["no product photo", "waybill", "photo of what arrived", "supplier hasn't given", "buyer hasn't given"]) {
      expect(missing).toContain(gap);
    }
  });

  it("never presents what one side said as confirmed", () => {
    const full = {
      document: JSON.stringify({ photos: ["p1"] }),
      shipment: JSON.stringify({ carrier: "GUO", tracking: "A1", note: "", photos: ["w"] }),
      evidence: [{ author: "B", photo: "d", caption: "", at: 1_798_619_000 }],
      statements: [{ author: "B", text: "Wet", at: 1 }, { author: "S", text: "Dry", at: 2 }],
    };
    expect(texts("Missing", full)).toBe("");
    expect(texts("Confirmed", full)).not.toMatch(/GUO|supplier (says|added)|buyer added/);
    expect(texts("Claimed", full)).toMatch(/GUO.*supplier added 1 photo when shipping.*buyer added 1 photo/);
  });

  it("copes with an order that has no paperwork", () => {
    expect(texts("Confirmed", { document: null, shipment: null })).toContain("Marked as shipped");
  });
});

describe("local money", () => {
  const at = (code: string, name: string, currency: string) => ({ code, name, currency, pay_in: [], pay_out: [] });
  const places = [at("GH", "Ghana", "GHS"), at("CN", "China", "CNY"), at("US", "United States", "USD")];

  it("shows each currency in its own way, and never as plain dollars", () => {
    expect(formatLocal("1206.22", "GHS")).toBe("GH₵1,206.22");
    expect(formatLocal("61587", "XOF")).toMatch(/61,587$/);
    expect(formatLocal("0.308", "KWD")).toContain("0.308");
    for (const other of ["AUD", "CAD", "HKD", "XCD", "SGD", "MXN"]) expect(formatLocal(5, other)).not.toMatch(/^\$/);
  });

  it("says nothing for dollars or without a rate", () => {
    expect(about(100n * 10_000_000n, "GHS", 12.0622)).toBe("GH₵1,206.22");
    expect(about(5n, "USD", 1)).toBeNull();
    expect(about(5n, "GHS", undefined)).toBeNull();
    expect(about(5n, "GHS", NaN)).toBeNull();
  });

  it("guesses the country from the browser, or admits it can't", () => {
    expect(guessCountry(places, ["fr", "zh-Hans-CN", "en-US"])?.name).toBe("China");
    expect(guessCountry(places, ["en", "en-ZZ"])).toBeUndefined();
  });
});

describe("deadline warnings", () => {
  const DAY = 86_400;
  const at = (status: Status) => ({ status, deliver_by: 10 * DAY, inspection_secs: 2 * DAY });
  it("gets louder as the buyer's time to object runs out", () => {
    const level = (now: number) => deadlineFor(at("Shipped"), "buyer", now)?.level;
    expect(level(8 * DAY)).toBe("calm");
    expect(level(9.5 * DAY)).toBe("soon");
    expect(level(11.5 * DAY)).toBe("urgent");
    // The supplier can claim from the first second after the deadline.
    expect(deadlineFor(at("Shipped"), "buyer", 12 * DAY)?.text).toMatch(/1 minute left/);
    expect(deadlineFor(at("Shipped"), "buyer", 12 * DAY + 1)?.text).toMatch(/can claim/);
  });
  it("warns only the person who can lose out", () => {
    expect(deadlineFor(at("Accepted"), "supplier", 0)?.text).toBe("10 days left to ship");
    expect(deadlineFor(at("Accepted"), "buyer", 0)).toBeNull();
    expect(deadlineFor(at("Shipped"), "supplier", 0)).toBeNull();
    expect(deadlineFor(at("Released"), "buyer", 0)).toBeNull();
  });
  it("never overstates the time left", () => {
    expect(timeLeft(3 * DAY - 1)).toBe("2 days");
    expect(timeLeft(2 * DAY - 1)).toBe("47 hours");
    expect(timeLeft(3600)).toBe("1 hour");
    expect(timeLeft(5)).toBe("1 minute");
  });
});

describe("tracking links", () => {
  it("finds the company in what the supplier typed", () => {
    expect(trackingLink("DHL Express", "12 3456-7890")).toEqual({ site: "dhl.com", href: "https://www.dhl.com/en/express/tracking.html?AWB=1234567890" });
    expect(trackingLink("Ghana Post EMS", "EE123456789GH")?.site).toBe("17track.net");
  });
  it("gives no link for unknown companies or odd numbers", () => {
    expect(trackingLink("Groups Transport", "1234567890")).toBeNull();
    expect(trackingLink("GUO Transport", "GUO-12345678")).toBeNull();
    expect(trackingLink("DHL", "123&x=https://evil.example")).toBeNull();
  });
});

describe("arbiter approvals", () => {
  const [one, two, outsider] = [Keypair.random(), Keypair.random(), Keypair.random()];
  const config = {
    passphrase: "Test SDF Network ; September 2015", escrow_id: "CAOHZOCOWLD4JOUKVU6X4POYR7VBJWUS5JLIUPDV2H2W5NM7ZQDKTYSK",
    arbiters: [one.publicKey(), two.publicKey()],
  } as Config;
  const split = { to_buyer: "580000000", nonce: "-9007199254740993", expires_ledger: 500 };
  const by = (pair: Keypair, order = 7) => ({
    ...split, author: pair.publicKey(), at: 1,
    signature: btoa(String.fromCharCode(...pair.sign(hash(toSign(config, order, split))))),
  });
  it("counts each real arbiter once on the same split", () => {
    const [found, ...rest] = proposals(config, 7, [by(one), by(two), by(one)]);
    expect(rest).toEqual([]);
    expect(found.signatures.map((s) => s.author)).toEqual([one.publicKey(), two.publicKey()]);
  });
  it("ignores outsiders, changed amounts and approvals for another order", () => {
    expect(proposals(config, 7, [by(outsider), { ...by(one), to_buyer: "0" }, by(one, 8), { ...by(one), author: two.publicKey() }])).toEqual([]);
  });
});
