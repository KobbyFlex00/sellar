import { useEffect, useState } from "react";
import { useParams } from "react-router";
import { api, type FullOrder, type Terms } from "../lib/api";
import { type ChainOrder, explain, readOrder } from "../lib/chain";
import { sha256Hex } from "../lib/hash";
import { formatMoney, parseMoney } from "../lib/money";
import { useSession } from "../session";
import { Agreement } from "../ui/Agreement";
import { History } from "../ui/History";
import { Loading, Notice, useLoad } from "../ui/parts";
import { Payout, Shipment, Waybill } from "../ui/Progress";

type Check = { label: string; ok: boolean };

/** Runs in the reader's browser against the network, not on Sellar's server. */
async function verify(order: FullOrder, chain: ChainOrder): Promise<Check[]> {
  if (!order.document) {
    return [{ label: "The agreement is missing for this order", ok: false }];
  }
  const terms: Terms = JSON.parse(order.document);
  const paid = chain.paid_supplier + chain.paid_buyer + chain.paid_fee;
  const closed = ["Released", "Refunded", "Resolved"].includes(chain.status);
  const checks: Check[] = [
    { label: "The agreement is exactly what the buyer signed", ok: (await sha256Hex(order.document)) === chain.terms_hash },
    { label: "The buyer and supplier match the contract", ok: terms.buyer.address === chain.buyer && terms.supplier.address === chain.supplier },
    { label: "The price matches the amount locked in escrow", ok: parseMoney(terms.total) === chain.amount },
    {
      label: "The status and payouts shown match the contract",
      ok: order.status === chain.status && BigInt(order.paid_supplier) === chain.paid_supplier &&
        BigInt(order.paid_buyer) === chain.paid_buyer && BigInt(order.paid_fee) === chain.paid_fee,
    },
  ];
  if (closed) checks.push({ label: "Everything locked was paid out", ok: paid === chain.amount });
  if (chain.shipment_hash) {
    checks.push({ label: "The shipment details are what the supplier signed", ok: !!order.shipment && (await sha256Hex(order.shipment)) === chain.shipment_hash });
  }
  return checks;
}

export function Receipt() {
  const { id, key } = useParams();
  const { config } = useSession();
  const { data: order, error } = useLoad(() => api<FullOrder>(`/receipts/${id}/${key}`), [id, key]);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!order) return;
    let live = true;
    setChecks(null);
    setFailed(null);
    readOrder(config!, Number(id)).then((c) => verify(order, c)).then((r) => live && setChecks(r), (e) => live && setFailed(explain(e)));
    return () => { live = false; };
  }, [order, config, id]);

  if (error) return <Notice>{error}</Notice>;
  if (!order) return <Loading what="receipt" />;
  const good = checks?.every((c) => c.ok);
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Waybill order={order} />
      <section aria-live="polite" className={`rounded-lg border-2 bg-paper p-6 ${checks && !good ? "border-clay" : "border-brand"}`}>
        <h2 className="text-2xl">
          {failed ? "Couldn't check this receipt" : !checks ? "Checking against the Stellar network…" : good ? "Receipt verified" : "This receipt does not match the network"}
        </h2>
        {failed && <p className="mt-2 text-clay">{failed}</p>}
        <ul className="mt-3 space-y-2">
          {checks?.map((c) => (
            <li key={c.label} className={c.ok ? "" : "font-semibold text-clay"}>
              <span className="inline-block w-20 font-semibold">{c.ok ? "Passed" : "Failed"}</span>{c.label}
            </li>
          ))}
        </ul>
        <p className="mt-4 text-sm text-muted">
          Your browser compared this page with the escrow contract directly. It proves what was agreed and paid,
          not that goods physically arrived.
        </p>
        <button type="button" className="btn btn-plain mt-4" onClick={() => void navigator.clipboard.writeText(location.href).then(() => setCopied(true))}>
          {copied ? "Link copied" : "Copy receipt link"}
        </button>
      </section>
      <section className="panel p-6"><h2 className="mb-3 text-xl">Payout of {formatMoney(order.amount)}</h2><Payout order={order} /></section>
      {order.shipment && <section className="panel p-6"><h2 className="mb-3 text-xl">Shipment</h2><Shipment document={order.shipment} /></section>}
      <section className="panel p-6"><h2 className="mb-3 text-xl">Agreement</h2>{order.document && <Agreement document={order.document} />}</section>
      <section className="panel p-6"><h2 className="mb-3 text-xl">History</h2><History events={order.events} config={config!} /></section>
    </div>
  );
}
