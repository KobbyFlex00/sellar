import { useState } from "react";
import { Link } from "react-router";
import { api, type Payment } from "../lib/api";
import { formatLocal } from "../lib/currency";
import { formatMoney, parseMoney } from "../lib/money";
import { useSession } from "../session";
import { About, LocalPayment } from "../ui/Pay";
import { day, Field, Loading, Notice, useLoad } from "../ui/parts";
import { NeedsSignIn } from "../ui/SignIn";

const LIMIT = 10_000n * 10_000_000n; // the test partner's, for one payment
const STATUS: Record<Payment["status"], string> = { pending: "On its way", done: "Done", failed: "Didn't go through", unknown: "Being checked" };

function Balance() {
  const { balance, profile, refreshBalance } = useSession();
  const { data, error, reload } = useLoad(() => api<Payment[]>("/payments"), []);
  const [text, setText] = useState<string | null>(null);
  const [sent, setSent] = useState<Payment | null>(null);

  const most = balance === null ? 0n : balance < LIMIT ? balance : LIMIT;
  const amount = text === null ? most : parseMoney(text);
  const valid = amount !== null && amount > 0n && amount <= most;

  return (
    <div className="grid items-start gap-8 lg:grid-cols-[1fr_26rem]">
      <section>
        <h1 className="text-4xl">Your money</h1>
        <p className="mt-4"><span className="num font-display text-5xl font-semibold">{balance === null ? "Unavailable" : formatMoney(balance)}</span></p>
        {balance !== null && <About amount={balance} className="text-lg" />}
        <p className="mt-3 max-w-prose text-muted">
          Held as test digital dollars on the Stellar test network, so its value in your own money moves with the exchange rate.
          Money locked in an order isn't counted here.
        </p>
        <h2 className="mt-8 text-xl">Payments</h2>
        {error ? <Notice>{error}</Notice> : !data ? <Loading what="your payments" /> : !data.length ? <p className="mt-2 text-muted">Nothing yet.</p> : (
          <ul className="panel mt-3 divide-y divide-line">
            {data.map((p) => (
              <li key={p.id} className="grid grid-cols-[1fr_auto] gap-x-4 px-5 py-4">
                <span className="font-semibold">{p.kind === "in" ? "Paid in" : "Cashed out"}, {p.method.toLowerCase()}</span>
                <span className="num text-right font-semibold">{formatLocal(p.local_amount, p.currency)}</span>
                <span className="text-muted">{day(p.created_at)}, {STATUS[p.status].toLowerCase()}</span>
                <span className="num text-right text-muted">{formatMoney(p.amount)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="panel space-y-4 p-6">
        <h2 className="text-2xl">Cash out</h2>
        {sent && <Notice kind="info">Test payout of {formatLocal(sent.local_amount, sent.currency)} sent. No real money moved.</Notice>}
        {!profile?.country ? <p><Link className="underline" to="/profile">Set up your profile</Link> so we know which money you use.</p>
          : !most ? <p className="text-muted">You have nothing to cash out. When a buyer confirms delivery, your payment lands here.</p> : (
            <>
              <Field label="Amount in dollars" hint={`Up to ${formatMoney(most)}${balance! > LIMIT ? " at a time" : ""}`}>
                <input className="input num" inputMode="decimal" value={text ?? formatMoney(most).replace(/[$,]/g, "")} onChange={(e) => { setText(e.target.value); setSent(null); }} />
              </Field>
              {valid ? (
                <LocalPayment kind="out" amount={amount} action="Cash out" done={async (p) => { setSent(p); setText(null); reload(); await refreshBalance(); }} />
              ) : <p className="text-clay">Enter an amount up to {formatMoney(most)}.</p>}
            </>
          )}
      </section>
    </div>
  );
}

export function Money() {
  const { wallet } = useSession();
  if (!wallet) return <NeedsSignIn why="See your balance and cash out." />;
  if (wallet.kind !== "email") return <Notice kind="info">Your money is in your own wallet. Cashing out here is for accounts opened with an email address.</Notice>;
  return <Balance key={wallet.address} />;
}
