// Local money is only ever shown as a guide. Orders are priced and held in dollars.
import type { Country } from "./api";

const formats = new Map<string, Intl.NumberFormat>();
function format(currency: string): Intl.NumberFormat {
  let found = formats.get(currency);
  if (!found) {
    const make = (currencyDisplay: "narrowSymbol" | "symbol") =>
      new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay });
    found = make("narrowSymbol");
    // Many currencies share "$", so those keep a form that can't be taken for US dollars.
    if (currency !== "USD" && found.formatToParts(1).some((p) => p.value === "$")) found = make("symbol");
    formats.set(currency, found);
  }
  return found;
}

/** "GH₵1,206.22", from an exact amount such as "1206.22". */
export const formatLocal = (amount: string | number, currency: string): string =>
  format(currency).format(Number(amount));

/** Roughly what an amount in dollars is worth, or null when there's nothing useful to add. */
export function about(stroops: bigint, currency: string, rate: number | undefined): string | null {
  if (!rate || currency === "USD") return null;
  return formatLocal((Number(stroops) / 1e7) * rate, currency);
}

/** Where someone probably is, from their browser's language settings, such as "en-GH". */
export function guessCountry(countries: Country[], languages: readonly string[] = navigator.languages): Country | undefined {
  for (const language of languages) {
    const region = /-([A-Z]{2})\b/.exec(language)?.[1];
    const found = region && countries.find((c) => c.code === region);
    if (found) return found;
  }
  return undefined;
}
