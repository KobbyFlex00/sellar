export type Profile = {
  address: string;
  name: string | null;
  country: string | null;
  city: string | null;
  about: string | null;
  role: "buyer" | "supplier" | null;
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
export type ChainEvent = { status: Status; tx_hash: string; ledger: number; at: string };
export type FullOrder = Order & {
  document: string | null;
  receipt_key: string | null;
  shipment: string | null;
  events: ChainEvent[];
  statements?: { author: string; text: string; at: number }[];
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
  fee_bps: number;
  countries: string[];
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

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(BASE + path, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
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
