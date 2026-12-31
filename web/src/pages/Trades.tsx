import { Link } from "react-router";
import { api, type Order } from "../lib/api";
import { formatMoney, shortNumber } from "../lib/money";
import { deadlineFor, needsAttention, roleOf } from "../lib/trade";
import { useSession } from "../session";
import { Deadline, Loading, Notice, place, StatusTag, useLoad } from "../ui/parts";
import { NeedsSignIn } from "../ui/SignIn";

function List({ title, orders, me, arbiters }: { title: string; orders: Order[]; me: string; arbiters: string[] }) {
  if (!orders.length) return null;
  return (
    <section className="mt-8">
      <h2 className="text-xl">{title}</h2>
      <ul className="panel mt-3 divide-y divide-line">
        {orders.map((o) => {
          const role = roleOf(o, me, arbiters);
          const warning = deadlineFor(o, role, Date.now() / 1000);
          const other = role === "buyer" ? o.supplier_profile : o.buyer_profile;
          return (
            <li key={o.id}>
              <Link to={`/trades/${o.id}`} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 px-5 py-4 hover:bg-mist">
                <span className="font-semibold">No. {shortNumber(o.id)}: {o.title ?? "Order placed outside Sellar"}</span>
                <span className="num text-right font-semibold">{formatMoney(o.amount)}</span>
                <span className="text-muted">
                  {role === "arbiter" ? "Dispute to decide" : `${role === "buyer" ? "Buying from" : "Selling to"} ${other.name ?? "unnamed trader"}, ${place(other)}`}
                </span>
                <StatusTag status={o.status} />
                {warning && <span className="col-span-2"><Deadline warning={warning} /></span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function Trades() {
  const { wallet, config } = useSession();
  const { data, error } = useLoad(
    () => (wallet ? api<{ orders: Order[]; fresh: boolean }>("/orders") : Promise.resolve(null)),
    [wallet?.address], 10_000,
  );
  if (!wallet) return <NeedsSignIn why="Your trades are private to the people on them." />;
  if (error && !data) return <Notice>{error}</Notice>;
  if (!data) return <Loading what="your trades" />;
  const now = Date.now() / 1000;
  const waiting = (o: Order) => needsAttention(o, roleOf(o, wallet.address, config!.arbiters), now);
  // The nearest deadline comes first.
  const due = (o: Order) => deadlineFor(o, roleOf(o, wallet.address, config!.arbiters), now)?.by ?? Infinity;
  const soonest = (a: Order, b: Order) => (due(a) === due(b) ? 0 : due(a) - due(b));
  const closed = (o: Order) => ["Released", "Refunded", "Resolved"].includes(o.status);
  const shared = { me: wallet.address, arbiters: config!.arbiters };
  return (
    <>
      <h1 className="text-4xl">My trades</h1>
      {!data.fresh && <div className="mt-4"><Notice kind="info">Can't reach the Stellar network, so this may be out of date.</Notice></div>}
      {data.orders.length === 0 && (
        <div className="mt-6"><Notice kind="info">No trades yet. <Link to="/" className="underline">Find something to buy</Link>, or <Link to="/sell" className="underline">list a product</Link>.</Notice></div>
      )}
      <List title="Waiting on you" orders={data.orders.filter(waiting).sort(soonest)} {...shared} />
      <List title="In progress" orders={data.orders.filter((o) => !waiting(o) && !closed(o))} {...shared} />
      <List title="Closed" orders={data.orders.filter(closed)} {...shared} />
    </>
  );
}
