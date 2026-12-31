import { type FormEvent, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, type Draft, type Listing, type Reputation, type Terms } from "../lib/api";
import { createOrder } from "../lib/chain";
import { sha256Hex } from "../lib/hash";
import { formatMoney, parseMoney } from "../lib/money";
import { findMismatch } from "../lib/trade";
import { useSession } from "../session";
import { Agreement } from "../ui/Agreement";
import { Field, Loading, Notice, place, ShippingMark, useLoad, useTask } from "../ui/parts";
import { About, LocalPayment } from "../ui/Pay";
import { Gallery } from "../ui/Photos";

type Detail = Listing & { reputation: Reputation | null };

export function TrackRecord({ value }: { value: Reputation | null }) {
  if (!value) return <p className="text-muted">Trade record unavailable right now.</p>;
  if (!value.completed && !value.disputed && !value.missed) return <p className="text-muted">No completed trades yet.</p>;
  return (
    <p>
      <strong>{value.completed}</strong> completed worth <strong className="num">{formatMoney(value.volume)}</strong>
      {", "}{value.disputed} disputed, {value.missed} never shipped. Counted by the escrow contract.
    </p>
  );
}

function OrderForm({ item }: { item: Detail }) {
  const { config, wallet, profile, balance, askSignIn, refreshBalance } = useSession();
  const go = useNavigate();
  const { busy, error, run } = useTask();
  const [quantity, setQuantity] = useState(String(item.min_quantity));
  const [form, setForm] = useState({
    delivery_days: String(Math.min(90, item.lead_days + 7)), inspection_days: "3", deliver_to: "", notes: "",
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  const count = /^\d{1,7}$/.test(quantity) ? Number(quantity) : 0;
  const total = (parseMoney(item.unit_price) ?? 0n) * BigInt(count);
  const poor = balance !== null && balance < total;

  if (wallet?.address === item.supplier.address) return <Notice kind="info">This is your own listing.</Notice>;
  if (wallet && config!.arbiters.includes(wallet.address)) return <Notice kind="info">Arbiters can't place orders.</Notice>;

  function review(e: FormEvent) {
    e.preventDefault();
    if (!wallet) return askSignIn();
    void run("review", async () => {
      const made = await api<Draft>("/terms", "POST", {
        listing_id: item.id, quantity: count, delivery_days: Number(form.delivery_days),
        inspection_days: Number(form.inspection_days), deliver_to: form.deliver_to, notes: form.notes,
      });
      // Don't take the server's word for it: check what is about to be signed.
      if ((await sha256Hex(made.document)) !== made.terms_hash) throw new Error("The agreement failed its integrity check. Please try again.");
      const wrong = findMismatch(JSON.parse(made.document) as Terms, made, {
        buyer: wallet.address, supplier: item.supplier.address, quantity: count, total, inspectionDays: Number(form.inspection_days), photos: item.photos,
      });
      if (wrong) throw new Error(`The ${wrong} on the agreement doesn't match what you entered. Reload the page and try again.`);
      setDraft(made);
    });
  }

  function pay() {
    return run("pay", async () => {
      const id = await createOrder(config!, wallet!, draft!);
      await api("/sync", "POST").catch(() => undefined); // the trade page syncs too
      void refreshBalance();
      go(`/trades/${id}`);
    });
  }

  const email = wallet?.kind === "email";
  if (draft) {
    const short = BigInt(draft.amount) - (balance ?? 0n);
    return (
      <section className="panel p-6">
        <h2 className="text-2xl">Check the agreement</h2>
        <p className="mt-1 mb-3 text-muted">Its fingerprint is saved on the network, so nobody can change it later.</p>
        <Agreement document={draft.document} />
        {error && <div className="mt-4"><Notice>{error}</Notice></div>}
        {email && poor && !busy && (
          <div className="mt-6 border-t border-line pt-5">
            {balance! > 0n && <p className="mb-3">You already have {formatMoney(balance!)}, so you only need to pay the rest.</p>}
            <LocalPayment kind="in" amount={short} action="Pay and lock it in escrow"
              done={async () => { await refreshBalance(); await pay(); }} />
          </div>
        )}
        <div className="mt-6 flex flex-wrap gap-3">
          {!(email && poor && !busy) && <button type="button" className="btn btn-main" disabled={!!busy || poor} onClick={pay}>
            {busy ? "Locking payment…" : `Lock ${formatMoney(draft.amount)} in escrow`}
          </button>}
          <button type="button" className="btn btn-plain" disabled={!!busy} onClick={() => setDraft(null)}>Change order</button>
        </div>
      </section>
    );
  }

  return (
    <form onSubmit={review} className="panel space-y-4 p-6">
      <h2 className="text-2xl">Place an order</h2>
      <Field label={`Quantity (${item.unit})`} hint={`Minimum ${item.min_quantity.toLocaleString()}`}>
        <input className="input num" type="number" required min={item.min_quantity} max={1000000} step={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Ship within (days)" hint={`Supplier needs ${item.lead_days}`}>
          <input className="input num" type="number" required min={item.lead_days} max={90} value={form.delivery_days} onChange={set("delivery_days")} />
        </Field>
        <Field label="Inspection (days)" hint="Extra time to check goods">
          <input className="input num" type="number" required min={1} max={14} value={form.inspection_days} onChange={set("inspection_days")} />
        </Field>
      </div>
      <Field label="Deliver to">
        <input className="input" required maxLength={200} placeholder="Shop, street, city" value={form.deliver_to} onChange={set("deliver_to")} />
      </Field>
      <Field label="Notes for the supplier (optional)">
        <textarea className="input" rows={2} maxLength={500} value={form.notes} onChange={set("notes")} />
      </Field>
      <p className="flex items-baseline justify-between border-t border-line pt-4">
        <span className="font-semibold">Total</span>
        <span className="text-right">
          <span className="num block font-display text-3xl font-semibold">{formatMoney(total)}</span>
          <About amount={total} />
        </span>
      </p>
      {error && <Notice>{error}</Notice>}
      {wallet && !email && poor && <Notice kind="info">You have {formatMoney(balance!)}. Use "Get test money" at the top of the page to add more.</Notice>}
      {wallet && !profile?.name ? (
        <Link to="/profile" className="btn btn-main w-full">Set up your profile to order</Link>
      ) : (
        <button className="btn btn-main w-full" disabled={!!busy || (!!wallet && !email && poor)}>
          {!wallet ? "Sign in to order" : busy ? "Preparing agreement…" : "Review agreement"}
        </button>
      )}
    </form>
  );
}

export function ListingPage() {
  const { id } = useParams();
  const { data: item, error } = useLoad(() => api<Detail>(`/listings/${id}`), [id]);
  if (error) return <Notice>{error} <Link className="underline" to="/">Back to the market</Link></Notice>;
  if (!item) return <Loading what="product" />;
  return (
    <div className="grid items-start gap-8 lg:grid-cols-[1fr_26rem]">
      <div>
        <Gallery hashes={item.photos} title={item.title} />
        <p className="mt-6 text-muted">{item.category}</p>
        <h1 className="mt-1 text-4xl">{item.title}</h1>
        <p className="mt-3 text-xl"><span className="num font-semibold">{formatMoney(parseMoney(item.unit_price) ?? 0n)}</span> per {item.unit} <About amount={parseMoney(item.unit_price) ?? 0n} className="text-base" /></p>
        <p className="mt-5 max-w-prose whitespace-pre-line">{item.description}</p>
        <section className="mt-8 flex gap-5 border-t border-line pt-6">
          <ShippingMark name={item.supplier.name} city={item.supplier.city} />
          <div className="min-w-0">
            <h2 className="text-xl">{item.supplier.name}</h2>
            <p className="text-muted">{place(item.supplier)}</p>
            {item.supplier.about && <p className="mt-2">{item.supplier.about}</p>}
            <div className="mt-2"><TrackRecord value={item.reputation} /></div>
          </div>
        </section>
      </div>
      <OrderForm item={item} />
    </div>
  );
}
