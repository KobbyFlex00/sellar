export type Profile = {
  address: string;
  name: string | null;
  country: string | null;
  city: string | null;
  about: string | null;
  role: "buyer" | "supplier" | null;
};
export type Country = { code: string; name: string; currency: string; pay_in: string[]; pay_out: string[] };
export type Quote = { amount: string; currency: string; local_amount: string; rate: string; methods: string[] };
export type Payment = Omit<Quote, "methods"> & {
  id: string;
  kind: "in" | "out";
  method: string;
  status: "pending" | "done" | "failed" | "unknown";
  tx_hash: string | null;
  created_at: number;
};
export type Reputation = { completed: number; disputed: number; missed: number; volume: string };
export type Listing = {
  id: string;
  title: string;
  description: string;
  category: string;
  unit: string;
  unit_price: string;
  min_quantity: number;
  lead_days: number;
  photos: string[];
  supplier: Profile;
};
export type Status =
  | "Funded" | "Accepted" | "Shipped" | "Disputed" | "Released" | "Refunded" | "Resolved";
export type Order = {
  id: number;
  buyer: string;
  supplier: string;
  amount: string;
  fee_bps: number;
  terms_hash: string;
  shipment_hash: string | null;
  deliver_by: number;
  inspection_secs: number;
  created_at: number;
  updated_at: number;
  status: Status;
  paid_supplier: string;
  paid_buyer: string;
  paid_fee: string;
  title: string | null;
  buyer_profile: Profile;
  supplier_profile: Profile;
};
export type Evidence = { author: string; photo: string; caption: string; at: number };
/** One arbiter's signature on a split. `to_buyer` and `nonce` are too big for a number. */
export type Decision = { author: string; to_buyer: string; nonce: string; expires_ledger: number; signature: string; at: number };
/** `photos` is missing from shipments and agreements made before photos existed. */
export type ShipmentDetails = { carrier: string; tracking: string; note: string; photos?: string[] };
export type ChainEvent = { status: Status; tx_hash: string; ledger: number; at: string };
export type FullOrder = Order & {
  document: string | null;
  receipt_key: string | null;
  shipment: string | null;
  events: ChainEvent[];
  statements?: { author: string; text: string; at: number }[];
  evidence?: Evidence[];
  /** Only sent to arbiters. */
  decisions?: Decision[];
  fresh: boolean;
};
export type Draft = {
  document: string;
  terms_hash: string;
  supplier: string;
  amount: string;
  deliver_by: number;
  inspection_secs: number;
};
export type Terms = {
  product: string;
  description: string;
  photos?: string[];
  unit: string;
  unit_price: string;
  quantity: number;
  total: string;
  currency: string;
  buyer: Profile;
  supplier: Profile;
  deliver_to: string;
  deliver_by: string;
  inspection_days: number;
  notes: string;
  rules: string[];
};
export type Config = {
  network: "local" | "testnet";
  rpc_url: string;
  passphrase: string;
  escrow_id: string;
  token_id: string;
  arbiter: string;
  /** The people behind the arbiter account, and how many must agree. */
  arbiters: string[];
  approvals_needed: number;
  fee_bps: number;
  countries: Country[];
  /** Email accounts and test payments are switched on. */
  easy: boolean;
  categories: string[];
  units: string[];
};

const BASE = (import.meta.env.VITE_API_URL ?? "http://localhost:5000") + "/api";

let token: string | null = null;
let onExpired: () => void = () => {};
export function setToken(value: string | null) {
  token = value;
}
export function setExpiredHandler(handler: () => void) {
  onExpired = handler;
}

/** Ends the session on the server too. If this fails, it still expires within 12 hours. */
export async function logout(savedToken: string): Promise<void> {
  await fetch(BASE + "/auth/logout", {
    method: "POST",
    headers: { Authorization: `Bearer ${savedToken}` },
    keepalive: true, // still sent if the page is closed straight away
  }).catch(() => undefined);
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export const photoPath = (hash: string, orderId?: number) =>
  orderId === undefined ? `/photos/${hash}` : `/orders/${orderId}/photos/${hash}`;
/** Address of a product photo. These are public, so an <img> can use it directly. */
export const photoUrl = (hash: string) => BASE + photoPath(hash);

export async function fetchBytes(path: string): Promise<ArrayBuffer> {
  let response: Response;
  try {
    // Product photos are cached for everyone, so only ask as someone when needed.
    const headers: HeadersInit = token && path.startsWith("/orders/") ? { Authorization: `Bearer ${token}` } : {};
    response = await fetch(BASE + path, { headers });
  } catch {
    throw new ApiError("Can't load this photo. Check your connection.", 0);
  }
  if (!response.ok) throw new ApiError("Can't load this photo right now.", response.status);
  return response.arrayBuffer();
}

/** Sends `body` as JSON, or as it is when it's a photo. */
export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const photo = body instanceof Blob;
  let response: Response;
  try {
    response = await fetch(BASE + path, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": photo ? body.type : "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : photo ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Can't reach Sellar. Check your connection and try again.", 0);
  }
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* a proxy error page, handled below */
  }
  if (!response.ok) {
    if (response.status === 401 && token) onExpired();
    const message = (data as { error?: string } | null)?.error;
    throw new ApiError(message ?? `Sellar returned an error (${response.status}).`, response.status);
  }
  return data as T;
}
