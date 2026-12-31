import { type FormEvent, type ReactNode, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { api, type Config, type FullOrder } from "../lib/api";
import { approve, type Proposal, proposals, settle } from "../lib/approvals";
import { act, type Action, readOrder } from "../lib/chain";
import { sha256Hex } from "../lib/hash";
import { formatMoney, parseMoney } from "../lib/money";
import { actionsFor, deadlineFor, type Role, roleOf } from "../lib/trade";
import { KNOWN_CARRIERS } from "../lib/tracking";
import { useSession } from "../session";
import { Agreement } from "../ui/Agreement";
import { CaseSummary, Evidence } from "../ui/Dispute";
import { History } from "../ui/History";
import { day, Deadline, Field, Loading, Notice, useLoad, useTask } from "../ui/parts";
import { PhotoPicker } from "../ui/Photos";
import { Payout, Shipment, Waybill } from "../ui/Progress";
import { NeedsSignIn } from "../ui/SignIn";

/** One sentence on where things stand, for the person reading. */
function situation(o: FullOrder, role: Role, now: number, config: Config): string {
  const deadline = day(o.deliver_by);
  const claimable = day(o.deliver_by + o.inspection_secs);
  const buyer = role === "buyer";
  switch (o.status) {
    case "Funded":
      if (buyer) return "Your payment is locked. The supplier needs to accept. Until then you can cancel for a full refund.";
      return now > o.deliver_by
        ? "The delivery deadline passed before this order was accepted, so it can only be cancelled."
        : `The buyer's payment is locked in escrow. Accept if you can ship by ${deadline}.`;
    case "Accepted":
      if (now > o.deliver_by)
        return buyer ? "The supplier missed the shipping deadline. You can take your money back." : "The shipping deadline has passed, so the buyer can take a refund.";
      return buyer ? `The supplier is preparing your goods. If they don't ship by ${deadline}, you can take a full refund.` : `Ship the goods and add the details by ${deadline}, or the buyer can take a refund.`;
    case "Shipped":
      if (buyer && now > o.deliver_by + o.inspection_secs)
        return "The inspection period is over, so the supplier can now claim the payment. If there's a problem, open a dispute right away.";
      if (buyer) return `Check the goods when they arrive, then release the payment. If there's a problem, open a dispute before ${claimable}. After that the supplier can claim the payment.`;
      return now > o.deliver_by + o.inspection_secs ? "The inspection period is over and the buyer hasn't responded. You can claim the payment." : `You're paid when the buyer confirms delivery. If they don't respond, you can claim the payment after ${claimable}.`;
    case "Disputed":
      if (role === "arbiter") {
        return config.approvals_needed > 1
          ? `Read the case summary and both sides, then agree on how to split the payment. ${config.approvals_needed} of ${config.arbiters.length} arbiters must approve the same split.`
          : "Read the case summary and both sides, then decide how to split the payment.";
      }
      return `The payment is frozen until ${config.approvals_needed > 1 ? `${config.approvals_needed} of ${config.arbiters.length} arbiters agree on a decision` : "the arbiter decides"}. Add your evidence and your side of the story below.`;
    case "Released": return "This trade is complete.";
    case "Refunded": return "This order was cancelled and the buyer got everything back.";
    case "Resolved": return "The arbiter settled this dispute.";
  }
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="panel p-6"><h2 className="mb-3 text-xl">{title}</h2>{children}</section>;
}

type Do = (action: Action, extra?: () => Promise<object>) => void;

function ShipForm({ order, busy, act }: { order: FullOrder; busy: boolean; act: Do }) {
  const [form, setForm] = useState({ carrier: "", tracking: "", note: "" });
  const [photos, setPhotos] = useState<string[]>([]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    act("ship", async () => {
      const made = await api<{ document: string; shipment_hash: string }>(`/orders/${order.id}/shipment`, "POST", { ...form, photos });
      if ((await sha256Hex(made.document)) !== made.shipment_hash) throw new Error("The shipment details failed their integrity check. Please try again.");
      return { shipment_hash: made.shipment_hash };
    });
  };
  return (
    <form onSubmit={submit} className="mt-4 grid gap-4 sm:grid-cols-2">
      <Field label="Carrier"><input className="input" list="carriers" required maxLength={80} placeholder="Transport company or driver" value={form.carrier} onChange={(e) => setForm({ ...form, carrier: e.target.value })} /></Field>
      <Field label="Tracking or waybill number"><input className="input" required maxLength={80} value={form.tracking} onChange={(e) => setForm({ ...form, tracking: e.target.value })} /></Field>
      <datalist id="carriers">{KNOWN_CARRIERS.map((c) => <option key={c} value={c} />)}</datalist>
      <div className="sm:col-span-2"><Field label="Note for the buyer (optional)"><input className="input" maxLength={300} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field></div>
      <div className="sm:col-span-2"><PhotoPicker label="Waybill or carrier's receipt" hint="Your proof of sending if there's a dispute. You can also add it later, but proof added now is stronger." value={photos} onChange={setPhotos} /></div>
      <button className="btn btn-main sm:justify-self-start" disabled={busy}>{busy ? "Recording shipment…" : "Mark as shipped"}</button>
    </form>
  );
}

const supplierGets = (order: FullOrder, refund: bigint) => {
  const gross = BigInt(order.amount) - refund;
  const fee = (gross * BigInt(order.fee_bps)) / 10_000n;
  return { net: gross - fee, fee };
};

type Decide = (refund: bigint, proposal?: Proposal) => void;

/** Splits other arbiters have signed, each waiting for enough approvals. */
function Proposals({ order, config, me, busy, decide }: { order: FullOrder; config: Config; me: string; busy: boolean; decide: Decide }) {
  const open = useMemo(() => proposals(config, order.id, order.decisions ?? []), [config, order.id, order.decisions]);
  if (!open.length) return null;
  return (
    <ul className="mt-4 space-y-3">
      {open.map((p) => {
        const refund = BigInt(p.to_buyer);
        const names = p.signatures.map((s) => (s.author === me ? "You" : `Arbiter ${config.arbiters.indexOf(s.author) + 1}`)).join(" and ");
        const missing = config.approvals_needed - p.signatures.length;
        return (
          <li key={p.nonce} className="rounded-md border border-line bg-paper p-4">
            <p className="num">{names} approved: buyer gets <strong>{formatMoney(refund)}</strong>, supplier gets <strong>{formatMoney(supplierGets(order, refund).net)}</strong>.</p>
            <p className="text-sm text-muted">{p.signatures.length} of {config.approvals_needed} approvals. No money has moved yet.</p>
            {p.signatures.some((s) => s.author === me)
              ? <p className="mt-2 font-semibold">Waiting for {missing} more {missing === 1 ? "arbiter" : "arbiters"}.</p>
              : <button type="button" className="btn btn-main mt-3" disabled={busy} onClick={() => decide(refund, p)}>
                  {busy ? "Approving…" : missing === 1 ? "Approve and settle" : "Approve this split"}
                </button>}
          </li>
        );
      })}
    </ul>
  );
}

function ResolveForm({ order, busy, decide, shared }: { order: FullOrder; busy: boolean; decide: Decide; shared: boolean }) {
  const [text, setText] = useState("");
  const refund = parseMoney(text);
  const total = BigInt(order.amount);
  const valid = refund !== null && refund <= total;
  const { net, fee } = supplierGets(order, valid ? refund : total);
  return (
    <form className="mt-4 max-w-md space-y-4" onSubmit={(e) => { e.preventDefault(); if (valid) decide(refund); }}>
      {shared && <h3 className="font-semibold">Suggest a split</h3>}
      <Field label="Refund to buyer" hint={`Between $0 and ${formatMoney(total)}. The supplier gets the rest, less the fee.`}>
        <input className="input num" inputMode="decimal" required placeholder="0.00" value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      {text && (valid
        ? <p className="num">Buyer gets <strong>{formatMoney(refund)}</strong>, supplier gets <strong>{formatMoney(net)}</strong>, fee {formatMoney(fee)}.</p>
        : <p className="text-clay">Enter an amount up to {formatMoney(total)}.</p>)}
      <button className="btn btn-main" disabled={busy || !valid}>{shared ? (busy ? "Approving…" : "Approve this split") : busy ? "Settling dispute…" : "Settle dispute"}</button>
    </form>
  );
}

function Statements({ order, reload }: { order: FullOrder; reload(): void }) {
  const [text, setText] = useState("");
  const { busy, error, run } = useTask();
  const who = (a: string) => a === order.buyer ? "Buyer" : a === order.supplier ? "Supplier" : "Arbiter";
  const open = order.status === "Disputed";
  return (
    <Section title="Both sides of the dispute">
      {!order.statements?.length && <p className="text-muted">Nobody has added a statement yet.</p>}
      <ul className="space-y-4">
        {order.statements?.map((s, i) => (
          <li key={i} className="border-l-3 border-line pl-4">
            <p className="text-sm text-muted">{who(s.author)}, {day(s.at)}</p>
            <p className="whitespace-pre-line">{s.text}</p>
          </li>
        ))}
      </ul>
      {open && (
        <form className="mt-4 space-y-3" onSubmit={(e) => {
          e.preventDefault();
          void run("say", async () => { await api(`/orders/${order.id}/statements`, "POST", { text }); setText(""); reload(); });
        }}>
          <Field label="Add a statement"><textarea className="input" required rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} /></Field>
          {error && <Notice>{error}</Notice>}
          <button className="btn btn-plain" disabled={!!busy}>{busy ? "Adding…" : "Add statement"}</button>
        </form>
      )}
    </Section>
  );
}

const CONFIRM: Partial<Record<Action, string>> = {
  confirm_delivery: "Release the payment to the supplier? This can't be undone.",
  cancel: "Cancel this order and refund the buyer? This can't be undone.",
  dispute: "Open a dispute? The payment freezes until it is settled by arbitration.",
  resolve: "Settle the dispute with this split? This can't be undone.",
};

export function Trade() {
  const id = Number(useParams().id);
  const { wallet, config, refreshBalance } = useSession();
  const { data: order, error, reload } = useLoad(
    () => (wallet ? api<FullOrder>(`/orders/${id}`) : Promise.resolve(null)), [id, wallet?.address], 8_000,
  );
  const task = useTask();
  if (!wallet) return <NeedsSignIn why="A trade's paperwork is only shown to the people on it." />;
  if (error && !order) return <Notice>{error}</Notice>;
  if (!order) return <Loading what="trade" />;

  const now = Date.now() / 1000;
  const role = roleOf(order, wallet.address, config!.arbiters);
  const actions = actionsFor(order, role, now);
  const can = (a: Action) => actions.includes(a);
  const closed = ["Released", "Refunded", "Resolved"].includes(order.status);

  const warning = deadlineFor(order, role, now);

  const summary = order.status === "Disputed" || order.status === "Resolved";
  const evidence = order.status === "Shipped" || summary || !!order.evidence?.length;

  const perform: Do = (action, extra) => {
    if (CONFIRM[action] && !window.confirm(CONFIRM[action])) return;
    void task.run(action, async () => {
      // The network decides, not our copy: stop early if the order has moved on.
      const live = await readOrder(config!, order.id);
      if (live.status !== order.status) { reload(); throw new Error("This order has just changed. Check its new status and try again."); }
      await act(config!, wallet, action, order.id, extra ? await extra() : {});
      await api("/sync", "POST").catch(() => undefined);
      reload();
      void refreshBalance();
    });
  };
  const shared = config!.approvals_needed > 1;
  const decide: Decide = (refund, proposal) => {
    if (!shared) return perform("resolve", async () => ({ to_buyer: refund }));
    const last = (proposal?.signatures.length ?? 0) + 1 >= config!.approvals_needed;
    if (last && !window.confirm(CONFIRM.resolve)) return;
    void task.run("resolve", async () => {
      const live = await readOrder(config!, order.id);
      if (live.status !== "Disputed") { reload(); throw new Error("This dispute has already been settled."); }
      const { mine, all } = await approve(config!, wallet, order.id, refund, proposal);
      if (last) {
        await settle(config!, wallet, order.id, all);
        await api("/sync", "POST").catch(() => undefined);
      } else {
        await api(`/orders/${order.id}/decisions`, "POST", mine);
      }
      reload();
    });
  };
  const button = (action: Action, label: string, doing: string, style = "btn-main") =>
    can(action) && <button type="button" className={`btn ${style}`} disabled={!!task.busy} onClick={() => perform(action)}>{task.busy === action ? doing : label}</button>;

  return (
    <div className="space-y-6">
      <Waybill order={order} />
      {!order.fresh && <Notice kind="info">Can't reach the Stellar network, so this may be out of date.</Notice>}
      {summary && role === "arbiter" && <CaseSummary order={order} />}
      <section aria-label="What happens next" className={`rounded-lg border-2 p-6 ${closed ? "border-line bg-paper" : "border-brand bg-brand-tint"}`}>
        {warning && <p className="mb-3"><Deadline warning={warning} /></p>}
        <p className="max-w-prose text-lg">{situation(order, role, now, config!)}</p>
        {can("ship") && <ShipForm order={order} busy={!!task.busy} act={perform} />}
        {can("resolve") && shared && <Proposals order={order} config={config!} me={wallet.address} busy={!!task.busy} decide={decide} />}
        {can("resolve") && <ResolveForm order={order} busy={!!task.busy} decide={decide} shared={shared} />}
        <div className="mt-4 flex flex-wrap gap-3 empty:hidden">
          {button("accept", "Accept order", "Accepting…")}
          {button("confirm_delivery", "Confirm delivery and pay", "Releasing payment…")}
          {button("refund_expired", "Take my money back", "Refunding…")}
          {button("claim", "Claim payment", "Claiming…")}
          {button("cancel", role === "supplier" ? "Decline order" : "Cancel order", "Cancelling…", "btn-plain")}
          {button("dispute", "Open a dispute", "Opening dispute…", "btn-risk")}
          {closed && order.receipt_key && <Link className="btn btn-main" to={`/receipt/${order.id}/${order.receipt_key}`}>View receipt</Link>}
          {wallet.kind === "email" && BigInt(role === "supplier" ? order.paid_supplier : order.paid_buyer) > 0n && <Link className="btn btn-plain" to="/money">Cash out</Link>}
        </div>
        {task.error && <div className="mt-4"><Notice>{task.error}</Notice></div>}
      </section>
      <div className="grid items-start gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          {summary && role !== "arbiter" && <CaseSummary order={order} />}
          {evidence && <Evidence order={order} role={role} reload={reload} />}
          {(order.status === "Disputed" || !!order.statements?.length) && <Statements order={order} reload={reload} />}
          {closed && <Section title="Where the money went"><Payout order={order} /></Section>}
          {order.shipment && <Section title="Shipment"><Shipment document={order.shipment} /></Section>}
          <Section title="Agreement">
            {order.document ? <Agreement document={order.document} /> : <p className="text-muted">This order was placed outside Sellar, so there is no written agreement to show.</p>}
          </Section>
        </div>
        <Section title="History"><History events={order.events} config={config!} /></Section>
      </div>
    </div>
  );
}
