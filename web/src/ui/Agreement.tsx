import type { Terms } from "../lib/api";
import { formatMoney, parseMoney } from "../lib/money";
import { day, place, Row } from "./parts";
import { PhotoGrid } from "./Photos";

export function Agreement({ document }: { document: string }) {
  const t: Terms = JSON.parse(document);
  return (
    <>
      <dl>
        <Row label="Goods">{t.product}: {t.quantity.toLocaleString()} × {t.unit}</Row>
        <Row label="Description">{t.description}</Row>
        {!!t.photos?.length && <Row label="Photos"><PhotoGrid hashes={t.photos} alt={t.product} /></Row>}
        <Row label="Price"><span className="num">{formatMoney(parseMoney(t.unit_price) ?? 0n)} per {t.unit}, {formatMoney(parseMoney(t.total) ?? 0n)} in total</span></Row>
        <Row label="Supplier">{t.supplier.name}, {place(t.supplier)}</Row>
        <Row label="Buyer">{t.buyer.name}, {place(t.buyer)}</Row>
        <Row label="Deliver to">{t.deliver_to}</Row>
        <Row label="Ship by">{day(t.deliver_by)}</Row>
        <Row label="Inspection">{t.inspection_days} days after the deadline</Row>
        {t.notes && <Row label="Notes">{t.notes}</Row>}
      </dl>
      <h3 className="mt-4 font-semibold">If something goes wrong</h3>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted">{t.rules.map((r) => <li key={r}>{r}</li>)}</ul>
    </>
  );
}
