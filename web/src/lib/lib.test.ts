import { describe, expect, it } from "vitest";
import type { Status, Terms } from "./api";
import { fromHex, sha256Hex, toHex } from "./hash";
import { formatMoney, parseMoney } from "./money";
import { actionsFor, findMismatch, needsAttention, roleOf } from "./trade";
import { wrongNetwork } from "./wallet";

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
    expect(roleOf({ buyer: "A", supplier: "B" }, "B", "C")).toBe("supplier");
    expect(roleOf({ buyer: "A", supplier: "B" }, null, "C")).toBe("viewer");
  });
});

describe("findMismatch", () => {
  const asked = { buyer: "A", supplier: "B", quantity: 5, total: 50n, inspectionDays: 2 };
  const draft = { amount: "50", supplier: "B", deliver_by: 1_800_000_000, inspection_secs: 172_800 };
  const terms = {
    buyer: { address: "A" }, supplier: { address: "B" }, quantity: 5, inspection_days: 2,
    deliver_by: new Date(1_800_000_000_000).toISOString(),
  } as Terms;
  it("passes honest terms and catches a tampered price or payee", () => {
    expect(findMismatch(terms, draft, asked)).toBeNull();
    expect(findMismatch(terms, { ...draft, amount: "51" }, asked)).toBe("price");
    expect(findMismatch(terms, { ...draft, supplier: "X" }, asked)).toBe("supplier");
    expect(findMismatch(terms, { ...draft, deliver_by: 1 }, asked)).toBe("deadline");
  });
});

describe("wrongNetwork", () => {
  it("names the network to switch to", () => {
    expect(wrongNetwork("PUBLIC", "Test SDF Network ; September 2015"))
      .toBe("Freighter is on Main Net. Open Freighter, switch the network to Test Net, then try again.");
    expect(wrongNetwork("TESTNET", "Standalone Network ; February 2017")).toContain("demo wallet");
  });
});
