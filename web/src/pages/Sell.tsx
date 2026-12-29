import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import { api, type Listing, type Reputation } from "../lib/api";
import { formatMoney, parseMoney } from "../lib/money";
import { useSession } from "../session";
import { Field, Loading, Notice, useLoad, useTask } from "../ui/parts";
import { NeedsSignIn } from "../ui/SignIn";
import { TrackRecord } from "./Listing";

const EMPTY = { title: "", description: "", unit_price: "", min_quantity: "1", lead_days: "3" };

function Shop({ address }: { address: string }) {
  const { config } = useSession();
  const { data, error, reload } = useLoad(() => api<{ listings: Listing[]; reputation: Reputation | null }>(`/suppliers/${address}`), [address]);
  const { busy, error: failed, run } = useTask();
  const [form, setForm] = useState({ ...EMPTY, category: config!.categories[0], unit: config!.units[0] });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run("add", async () => {
      await api("/listings", "POST", { ...form, min_quantity: Number(form.min_quantity), lead_days: Number(form.lead_days) });
      setForm({ ...form, ...EMPTY });
      reload();
    });
  };
  return (
    <div className="grid items-start gap-8 lg:grid-cols-[1fr_26rem]">
      <section>
        <h1 className="text-4xl">Your products</h1>
        {error ? <Notice>{error}</Notice> : !data ? <Loading what="your products" /> : (
          <>
            <div className="mt-2"><TrackRecord value={data.reputation} /></div>
            {data.listings.length === 0 ? <div className="mt-5"><Notice kind="info">Nothing listed yet. Add your first product with the form.</Notice></div> : (
              <ul className="panel mt-5 divide-y divide-line">
                {data.listings.map((x) => (
                  <li key={x.id} className="flex items-center justify-between gap-4 px-5 py-4">
                    <div className="min-w-0">
                      <Link to={`/listing/${x.id}`} className="font-semibold hover:underline">{x.title}</Link>
                      <p className="num text-muted">{formatMoney(parseMoney(x.unit_price) ?? 0n)} per {x.unit}, minimum {x.min_quantity.toLocaleString()}</p>
                    </div>
                    <button type="button" className="btn btn-plain" disabled={!!busy} aria-label={`Remove ${x.title}`}
                      onClick={() => run(x.id, async () => { await api(`/listings/${x.id}`, "DELETE"); reload(); })}>
                      {busy === x.id ? "Removing…" : "Remove"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>
      <form onSubmit={submit} className="panel space-y-4 p-6">
        <h2 className="text-2xl">Add a product</h2>
        <Field label="Product name"><input className="input" required maxLength={100} value={form.title} onChange={set("title")} /></Field>
        <Field label="Description" hint="Grade, size, packaging. This becomes part of every agreement."><textarea className="input" required rows={3} maxLength={1000} value={form.description} onChange={set("description")} /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Category"><select className="input" value={form.category} onChange={set("category")}>{config!.categories.map((c) => <option key={c}>{c}</option>)}</select></Field>
          <Field label="Sold by the"><select className="input" value={form.unit} onChange={set("unit")}>{config!.units.map((c) => <option key={c}>{c}</option>)}</select></Field>
          <Field label="Price (tUSD)"><input className="input num" required inputMode="decimal" pattern="\d+(\.\d{1,7})?" title="A number such as 12.50" value={form.unit_price} onChange={set("unit_price")} /></Field>
          <Field label="Minimum order"><input className="input num" required type="number" min={1} max={1000000} value={form.min_quantity} onChange={set("min_quantity")} /></Field>
          <Field label="Days to ship"><input className="input num" required type="number" min={1} max={60} value={form.lead_days} onChange={set("lead_days")} /></Field>
        </div>
        {failed && <Notice>{failed}</Notice>}
        <button className="btn btn-main w-full" disabled={!!busy}>{busy === "add" ? "Adding…" : "Add product"}</button>
      </form>
    </div>
  );
}

export function Sell() {
  const { wallet, profile } = useSession();
  if (!wallet) return <NeedsSignIn why="List products and receive protected payments." />;
  if (profile?.role !== "supplier") {
    return <Notice kind="info">To list products, <Link to="/profile" className="underline">update your profile</Link> and choose "Sell and buy".</Notice>;
  }
  return <Shop key={wallet.address} address={wallet.address} />;
}
