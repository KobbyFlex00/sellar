/**
 * Tracking pages of delivery companies we know. Suppliers can't add their own
 * links, because a made-up tracking page would be easy to fake.
 */
const CARRIERS: { name: string; match: RegExp; site: string; page: (n: string) => string }[] = [
  { name: "DHL", match: /\bdhl\b/i, site: "dhl.com", page: (n) => `https://www.dhl.com/en/express/tracking.html?AWB=${n}` },
  { name: "FedEx", match: /\bfedex\b/i, site: "fedex.com", page: (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}` },
  { name: "UPS", match: /\bups\b/i, site: "ups.com", page: (n) => `https://www.ups.com/track?tracknum=${n}` },
  { name: "USPS", match: /\busps\b/i, site: "usps.com", page: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}` },
  { name: "Royal Mail", match: /\broyal mail\b/i, site: "royalmail.com", page: (n) => `https://www.royalmail.com/track-your-item#/tracking-results/${n}` },
  { name: "Maersk", match: /\bmaersk\b/i, site: "maersk.com", page: (n) => `https://www.maersk.com/tracking/${n}` },
  // Post offices share one international numbering system, which 17TRACK covers.
  { name: "EMS or post office", match: /\bems\b|\bpost\b|\bnipost\b/i, site: "17track.net", page: (n) => `https://t.17track.net/en#nums=${n}` },
];

export const KNOWN_CARRIERS = CARRIERS.map((c) => c.name);

/** Where to check a parcel, or null when we don't know the company or the number looks wrong. */
export function trackingLink(carrier: string, tracking: string): { site: string; href: string } | null {
  const number = tracking.replace(/[\s-]/g, "");
  const found = CARRIERS.find((c) => c.match.test(carrier));
  return found && /^[a-z0-9]{8,40}$/i.test(number) ? { site: found.site, href: found.page(number) } : null;
}
