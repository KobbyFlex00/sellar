// Amounts are whole "stroops" (7 decimal places) held as bigint, never floats.
const SCALE = 10_000_000n;

export function parseMoney(text: string): bigint | null {
  const match = /^(\d{1,12})(?:\.(\d{1,7}))?$/.exec(text.trim());
  if (!match) return null;
  return BigInt(match[1]) * SCALE + BigInt((match[2] ?? "").padEnd(7, "0"));
}

/** "$1,234.50". Shows extra decimals only when they exist, never rounds. */
export function formatMoney(value: bigint | string): string {
  const v = BigInt(value);
  const abs = v < 0n ? -v : v;
  const whole = (abs / SCALE).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cents = (abs % SCALE).toString().padStart(7, "0").replace(/0{1,5}$/, "");
  return `${v < 0n ? "-" : ""}$${whole}.${cents}`;
}

/** Order numbers are long, so people see the last four digits. */
export const shortNumber = (id: number) => String(id).slice(-4).padStart(4, "0");
