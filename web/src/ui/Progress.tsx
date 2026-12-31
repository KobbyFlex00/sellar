import type { Order, ShipmentDetails } from "../lib/api";
import { formatMoney, shortNumber } from "../lib/money";
import { trackingLink } from "../lib/tracking";
import { About } from "./Pay";
import { place, Row, ShippingMark, StatusTag } from "./parts";

const STEPS = ["Payment locked", "Accepted", "Shipped", "Paid out"];
const REACHED: Partial<Record<Order["status"], number>> = { Funded: 1, Accepted: 2, Shipped: 3, Disputed: 3, Released: 4 };

export function Waybill({ order }: { order: Order }) {
  const reached = REACHED[order.status];
  return (
    <header className="panel overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 p-6">
        <ShippingMark name={order.supplier_profile.name} city={order.supplier_profile.city} number={shortNumber(order.id)} size={104} />
        <div className="min-w-0 flex-1 basis-60">
          <h1 className="text-3xl">{order.title ?? `Order ${shortNumber(order.id)}`}</h1>
          <p className="mt-1 text-muted">{place(order.supplier_profile)} to {place(order.buyer_profile)}</p>
        </div>
        <div className="sm:text-right">
          <p className="num font-display text-3xl font-semibold">{formatMoney(order.amount)}</p>
          <About amount={order.amount} />
          <div className="mt-1"><StatusTag status={order.status} /></div>
        </div>
      </div>
      {reached && (
        <ol className="grid grid-cols-4 border-t border-dashed border-line text-sm sm:text-base">
          {STEPS.map((step, i) => (
            <li key={step} aria-current={i + 1 === reached ? "step" : undefined}
              className={`border-t-4 px-3 py-3 sm:px-6 ${i < reached ? "border-brand font-semibold" : "border-line text-muted"}`}>
              {step}<span className="sr-only">{i < reached ? " (done)" : " (not yet)"}</span>
            </li>
          ))}
        </ol>
      )}
    </header>
  );
}

export function Payout({ order }: { order: Order }) {
  return (
    <dl className="num">
      <Row label="To supplier">{formatMoney(order.paid_supplier)}</Row>
      <Row label="Back to buyer">{formatMoney(order.paid_buyer)}</Row>
      <Row label={`Sellar fee (${order.fee_bps / 100}%)`}>{formatMoney(order.paid_fee)}</Row>
    </dl>
  );
}

export function Shipment({ document }: { document: string }) {
  const s: ShipmentDetails = JSON.parse(document);
  const link = trackingLink(s.carrier, s.tracking);
  return (
    <dl>
      <Row label="Carrier">{s.carrier}</Row>
      <Row label="Tracking">
        {s.tracking}
        {link
          ? <a className="block text-brand underline underline-offset-2" target="_blank" rel="noreferrer" href={link.href}>Check it on {link.site}</a>
          : <span className="block text-sm text-muted">We don't have a tracking page for this, so ask the carrier directly.</span>}
        <span className="block text-sm text-muted">The supplier typed this in. Check that the dates and places match your order.</span>
      </Row>
      {s.note && <Row label="Note">{s.note}</Row>}
      {!!s.photos?.length && <Row label="Proof">{s.photos.length === 1 ? "1 photo" : `${s.photos.length} photos`}, shown only to the people on this trade</Row>}
    </dl>
  );
}
