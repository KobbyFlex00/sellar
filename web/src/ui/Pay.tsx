import { useEffect, useRef, useState } from "react";
import { api, ApiError, type Payment, type Quote } from "../lib/api";
import { formatLocal } from "../lib/currency";
import { formatMoney } from "../lib/money";
import { useSession } from "../session";
import { Notice, useTask } from "./parts";

/** An amount in dollars, as money the reader knows. Shows nothing when it adds nothing. */
export function About({ amount, className = "" }: { amount: bigint | string; className?: string }) {
  const text = useSession().about(BigInt(amount));
  return text && <span className={`num text-muted ${className}`}>about {text}</span>;
}

/**
 * Pay in with, or cash out to, local money. Only the local side is pretend: the
 * dollars behind it really move on the test network.
 */
export function LocalPayment({ kind, amount, action, done }: {
  kind: "in" | "out"; amount: bigint; action: string; done(payment: Payment): Promise<void> | void;
}) {
  const [quote, setQuote] = useState<Quote | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [method, setMethod] = useState("");
  const [asking, setAsking] = useState(false);
  const { busy, error, run } = useTask();
  // Kept until the server answers, so trying again after a lost connection can't pay twice.
  const id = useRef<string | null>(null);

  useEffect(() => {
    let live = true;
    setQuote(null);
    setProblem(null);
    setAsking(false);
    // Waits for a pause in typing.
    const timer = setTimeout(() => {
      api<Quote>(`/payments/quote?kind=${kind}&amount=${amount}`).then(
        (q) => { if (live) { setQuote(q); setMethod((m) => (q.methods.includes(m) ? m : q.methods[0])); } },
        (e: Error) => { if (live) setProblem(e.message); },
      );
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [kind, amount, version]);

  if (problem) return <Notice>{problem}</Notice>;
  if (!quote) return <p role="status" className="text-muted">Getting today's rate…</p>;
  const local = formatLocal(quote.local_amount, quote.currency);

  const send = () => run("send", async () => {
    id.current ??= crypto.randomUUID();
    let payment: Payment;
    try {
      payment = await api<Payment>("/payments", "POST", {
        id: id.current, kind, method, amount: quote.amount, local_amount: quote.local_amount,
      });
      id.current = null;
    } catch (e) {
      if (e instanceof ApiError && e.status) {
        id.current = null;
        setAsking(false);
        if (e.status === 409) setVersion((v) => v + 1);
      }
      throw e;
    }
    await done(payment);
  });

  return (
    <div className="space-y-4">
      <fieldset disabled={asking || !!busy}>
        <legend className="mb-1 font-semibold">{kind === "in" ? "Pay with" : "Send it to my"}</legend>
        <div className="flex flex-wrap gap-x-6">
          {quote.methods.map((m) => (
            <label key={m} className="flex min-h-11 items-center gap-2">
              <input type="radio" name="method" checked={method === m} onChange={() => setMethod(m)} className="size-5 accent-brand" />
              {kind === "in" ? m : m === "Bank transfer" ? "bank account" : m.toLowerCase()}
            </label>
          ))}
        </div>
      </fieldset>
      <p>
        <span className="num font-display text-3xl font-semibold">{local}</span>
        <span className="num block text-sm text-muted">
          {formatMoney(quote.amount)}{quote.currency !== "USD" && ` at ${Number(quote.rate).toLocaleString("en", { maximumFractionDigits: 4 })} ${quote.currency} to the dollar`}. No partner fee in this test. A real partner would charge one.
        </span>
      </p>
      {asking ? (
        <div role="group" aria-label="Test payment" className="rounded-md border-2 border-amber bg-amber-tint p-4">
          <p className="font-semibold text-amber-ink">Test only: no real money moves</p>
          <p className="mt-1">
            {kind === "in"
              ? `This stands in for the ${method.toLowerCase()} step. Approve paying ${local} to Sellar's test payment partner?`
              : `This stands in for the payout. Send ${local} to your ${method === "Bank transfer" ? "bank account" : method.toLowerCase()}?`}
          </p>
          <div className="mt-3 flex flex-wrap gap-3">
            <button type="button" className="btn btn-main" disabled={!!busy} onClick={send}>
              {busy ? "Sending, about 20 seconds…" : kind === "in" ? `Approve ${local}` : `Send ${local}`}
            </button>
            <button type="button" className="btn btn-plain" disabled={!!busy} onClick={() => setAsking(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <button type="button" className="btn btn-main w-full" onClick={() => setAsking(true)}>{action}</button>
      )}
      {error && <Notice>{error}</Notice>}
      <p className="text-sm text-muted">Sellar never asks for card, phone or bank details in this test.</p>
    </div>
  );
}
