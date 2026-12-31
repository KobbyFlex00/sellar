import type { Order, Status, Terms } from "./api";
import type { Action } from "./chain";

export type Role = "buyer" | "supplier" | "arbiter" | "viewer";

export function roleOf(order: Pick<Order, "buyer" | "supplier">, me: string | null, arbiters: string[]): Role {
  if (me === order.buyer) return "buyer";
  if (me === order.supplier) return "supplier";
  if (me && arbiters.includes(me)) return "arbiter";
  return "viewer";
}

type Timing = Pick<Order, "status" | "deliver_by" | "inspection_secs">;

/** What this person can do now. Mirrors the contract, which has the final say. */
export function actionsFor(order: Timing, role: Role, now: number): Action[] {
  const late = now > order.deliver_by;
  switch (order.status) {
    case "Funded":
      if (role === "supplier") return late ? ["cancel"] : ["accept", "cancel"];
      return role === "buyer" ? ["cancel"] : [];
    case "Accepted":
      if (role === "supplier") return late ? [] : ["ship"];
      return role === "buyer" && late ? ["refund_expired"] : [];
    case "Shipped":
      if (role === "buyer") return ["confirm_delivery", "dispute"];
      if (role === "supplier") {
        return now > order.deliver_by + order.inspection_secs ? ["claim", "dispute"] : ["dispute"];
      }
      return [];
    case "Disputed":
      return role === "arbiter" ? ["resolve"] : [];
    default:
      return [];
  }
}

export function needsAttention(order: Timing, role: Role, now: number): boolean {
  const main: Action[] = ["accept", "ship", "confirm_delivery", "refund_expired", "claim", "resolve"];
  return actionsFor(order, role, now).some((a) => main.includes(a));
}

const HOUR = 3600;
const DAY = 24 * HOUR;

/** Rounded down, so nobody is told they have longer than they do. */
export function timeLeft(secs: number): string {
  const [n, unit] = secs >= 2 * DAY ? [Math.floor(secs / DAY), "day"]
    : secs >= HOUR ? [Math.floor(secs / HOUR), "hour"]
    : [Math.max(1, Math.floor(secs / 60)), "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

export type Warning = { level: "calm" | "soon" | "urgent"; text: string; by: number };

/** The deadline this person loses out by missing, or null when nothing is at stake for them. */
export function deadlineFor(order: Timing, role: Role, now: number): Warning | null {
  const warn = (by: number, todo: string, missed: string): Warning => {
    const left = by - now;
    if (left < 0) return { level: "urgent", text: missed, by };
    return { level: left < DAY ? "urgent" : left < 3 * DAY ? "soon" : "calm", text: `${timeLeft(left)} left to ${todo}`, by };
  };
  if (role === "supplier" && order.status === "Funded")
    return warn(order.deliver_by, "accept and ship", "Too late to accept this order");
  if (role === "supplier" && order.status === "Accepted")
    return warn(order.deliver_by, "ship", "Shipping deadline missed. The buyer can take a refund");
  if (role === "buyer" && order.status === "Shipped")
    return warn(order.deliver_by + order.inspection_secs, "check your goods or open a dispute",
      "Time is up. The supplier can claim the payment at any moment");
  return null;
}

export const STATUS_LABEL: Record<Status, string> = {
  Funded: "Awaiting supplier",
  Accepted: "Preparing goods",
  Shipped: "On the way",
  Disputed: "In dispute",
  Released: "Paid out",
  Refunded: "Refunded",
  Resolved: "Dispute settled",
};

/**
 * Check a server-written agreement against what the buyer actually asked for.
 * Returns the first mismatch, or null when it is safe to sign.
 */
export function findMismatch(
  terms: Terms,
  draft: { amount: string; supplier: string; deliver_by: number; inspection_secs: number },
  asked: { buyer: string; supplier: string; quantity: number; total: bigint; inspectionDays: number; photos: string[] },
): string | null {
  if (terms.buyer.address !== asked.buyer) return "buyer";
  if (terms.supplier.address !== asked.supplier || draft.supplier !== asked.supplier) return "supplier";
  if (terms.quantity !== asked.quantity) return "quantity";
  if (BigInt(draft.amount) !== asked.total) return "price";
  if (Date.parse(terms.deliver_by) !== draft.deliver_by * 1000) return "deadline";
  if (terms.inspection_days !== asked.inspectionDays || draft.inspection_secs !== asked.inspectionDays * 86400)
    return "inspection period";
  if ((terms.photos ?? []).join() !== asked.photos.join()) return "set of photos";
  return null;
}
