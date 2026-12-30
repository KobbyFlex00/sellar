import { day } from "../ui/parts";
import type { FullOrder, ShipmentDetails, Terms } from "./api";

export type Fact = { kind: "Confirmed" | "Claimed" | "Missing"; text: string };

const photos = (n: number) => (n === 1 ? "1 photo" : `${n} photos`);

/**
 * What is known about a dispute, for whoever has to judge it. It separates what
 * the contract proves from what someone says, and never names a winner.
 */
export function caseFacts(
  order: Pick<FullOrder, "buyer" | "supplier" | "deliver_by" | "document" | "shipment" | "events" | "evidence" | "statements">,
): Fact[] {
  const facts: Fact[] = [];
  const add = (kind: Fact["kind"], text: string) => facts.push({ kind, text });
  const at = (status: string) => order.events.find((e) => e.status === status)?.at;
  const from = (who: string) => (order.evidence ?? []).filter((e) => e.author === who);
  const spoke = (who: string) => (order.statements ?? []).some((s) => s.author === who);

  const terms: Terms | null = order.document ? JSON.parse(order.document) : null;
  const shipment: ShipmentDetails | null = order.shipment ? JSON.parse(order.shipment) : null;

  // The contract refuses to mark an order as shipped after its deadline.
  const shipped = at("Shipped");
  if (shipped) add("Confirmed", `Marked as shipped on ${day(shipped)}, before the deadline of ${day(order.deliver_by)}.`);
  const disputed = at("Disputed");
  if (disputed) add("Confirmed", `Dispute opened on ${day(disputed)}.`);

  const promised = terms?.photos?.length ?? 0;
  if (promised) add("Confirmed", `The buyer agreed to ${photos(promised)} of the product, fixed in the signed agreement.`);
  else add("Missing", "The agreement has no product photo, only the written description.");

  if (shipment) {
    add("Claimed", `The supplier says ${shipment.carrier} took the goods, tracking ${shipment.tracking}. Sellar hasn't checked this with the carrier.`);
  }
  const proof = shipment?.photos?.length ?? 0;
  const late = from(order.supplier);
  if (proof) add("Claimed", `The supplier added ${photos(proof)} when shipping. ${proof === 1 ? "It hasn't" : "They haven't"} changed since.`);
  if (late.length) add("Claimed", `The supplier added ${photos(late.length)} after shipping, first on ${day(late[0].at)}.`);
  if (!proof && !late.length) add("Missing", "The supplier hasn't added a waybill or delivery receipt.");

  const received = from(order.buyer);
  if (received.length) add("Claimed", `The buyer added ${photos(received.length)}, first on ${day(received[0].at)}.`);
  else add("Missing", "The buyer hasn't added a photo of what arrived.");

  if (!spoke(order.supplier)) add("Missing", "The supplier hasn't given a statement.");
  if (!spoke(order.buyer)) add("Missing", "The buyer hasn't given a statement.");
  return facts;
}
