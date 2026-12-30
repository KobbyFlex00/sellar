import { useState } from "react";
import { Link } from "react-router";
import { api, type Listing } from "../lib/api";
import { formatMoney, parseMoney } from "../lib/money";
import { useSession } from "../session";
import { Loading, Notice, place, useLoad } from "../ui/parts";
import { About } from "../ui/Pay";
import { CardPhoto } from "../ui/Photos";

export function Card({ item }: { item: Listing }) {
  return (
    <Link to={`/listing/${item.id}`} className="panel flex flex-col transition-colors hover:border-brand">
      <CardPhoto hash={item.photos[0]} name={item.supplier.name} city={item.supplier.city} />
      <div className="flex flex-1 flex-col p-5">
      <h3 className="text-xl leading-snug">{item.title}</h3>
      <p className="mt-1 text-muted">{item.supplier.name}, {place(item.supplier)}</p>
      <p className="mt-auto pt-5">
        <span className="num font-display text-2xl font-semibold">{formatMoney(parseMoney(item.unit_price) ?? 0n)}</span>
        <span className="text-muted"> per {item.unit}</span>
        <About amount={parseMoney(item.unit_price) ?? 0n} className="block" />
      </p>
      <p className="text-sm text-muted">Minimum {item.min_quantity.toLocaleString()}, ready in {item.lead_days} days</p>
      </div>
    </Link>
  );
}

export function Market() {
  const { config, profile, country, pickCountry } = useSession();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const { data, error } = useLoad(
    () => api<Listing[]>(`/listings?${new URLSearchParams({ q: query, category })}`),
    [query, category],
  );
  return (
    <>
      <section className="rounded-lg border-t-8 border-amber bg-brand px-6 py-8 text-white sm:px-8 sm:py-10">
        <h1 className="text-4xl sm:text-5xl">Pay when it arrives.</h1>
        <p className="mt-3 max-w-2xl text-lg">
          Buy from suppliers in any country, at prices you understand. Your payment stays locked until you confirm
          delivery, and comes back to you if the goods never ship.
        </p>
      </section>
      <form role="search" className="mt-7 flex flex-wrap gap-3" onSubmit={(e) => { e.preventDefault(); setQuery(search); }}>
        <input type="search" aria-label="Search products" placeholder="Search products" value={search}
          onChange={(e) => { setSearch(e.target.value); if (!e.target.value) setQuery(""); }} className="input min-w-0 flex-1 basis-56" />
        <select aria-label="Category" className="input w-auto" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {config!.categories.map((c) => <option key={c}>{c}</option>)}
        </select>
        {!profile?.country && (
          <select aria-label="Show prices for" className="input w-auto max-w-full" value={country?.code ?? ""} onChange={(e) => pickCountry(e.target.value)}>
            {!country && <option value="">Your country</option>}
            {config!.countries.map((c) => <option key={c.code} value={c.code}>{c.name} ({c.currency})</option>)}
          </select>
        )}
        <button className="btn btn-main">Search</button>
      </form>
      <section aria-label="Products" className="mt-6">
        {error ? <Notice>{error}</Notice> : !data ? <Loading what="products" /> : data.length === 0 ? (
          <Notice kind="info">
            {query || category ? "Nothing matches that search. Try a different word or category." : "No products yet. Sign in as a supplier to list the first one."}
          </Notice>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{data.map((x) => <Card key={x.id} item={x} />)}</div>
        )}
      </section>
    </>
  );
}
