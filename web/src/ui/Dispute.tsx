import { type FormEvent, useState } from "react";
import { api, type Evidence as Item, type FullOrder, type ShipmentDetails, type Terms } from "../lib/api";
import { caseFacts, type Fact } from "../lib/case";
import type { Role } from "../lib/trade";
import { day, Field, Notice, useTask } from "./parts";
import { PhotoGrid, PhotoPicker } from "./Photos";

const TONE: Record<Fact["kind"], string> = {
  Confirmed: "bg-brand-tint text-brand-dark",
  Claimed: "bg-amber-tint text-amber-ink",
  Missing: "bg-clay-tint text-clay",
};

/** Promised against received, and what is proven, only claimed, or missing. */
export function CaseSummary({ order }: { order: FullOrder }) {
  const terms: Terms | null = order.document ? JSON.parse(order.document) : null;
  const received = (order.evidence ?? []).filter((e) => e.author === order.buyer).map((e) => e.photo);
  return (
    <section className="panel p-6">
      <h2 className="text-xl">Case summary</h2>
      <p className="mt-1 text-muted">Sellar sorts the facts. It doesn't decide who is right.</p>
      <div className="mt-4 grid gap-6 sm:grid-cols-2">
        <div>
          <h3 className="mb-2 font-semibold">What was promised</h3>
          {terms?.photos?.length ? <PhotoGrid hashes={terms.photos} alt="Promised product" /> : <p className="text-muted">No product photo in the agreement.</p>}
        </div>
        <div>
          <h3 className="mb-2 font-semibold">What the buyer says arrived</h3>
          {received.length ? <PhotoGrid hashes={received} orderId={order.id} alt="Goods received" /> : <p className="text-muted">No photos from the buyer yet.</p>}
        </div>
      </div>
      <ul className="mt-5 space-y-3">
        {caseFacts(order).map((f) => (
          <li key={f.text} className="flex flex-col gap-1 sm:flex-row sm:gap-3">
            <span className={`w-24 shrink-0 self-start rounded px-2 py-0.5 text-center text-sm font-semibold ${TONE[f.kind]}`}>{f.kind}</span>
            <span>{f.text}</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-sm text-muted">
        "Confirmed" comes from the escrow contract or the signed agreement. "Claimed" means one side said it. Photos can be staged,
        and a waybill shows that a parcel was sent, not what was inside.
      </p>
    </section>
  );
}

function Side({ title, order, items, shipped }: { title: string; order: FullOrder; items: Item[]; shipped?: string[] }) {
  return (
    <div>
      <h3 className="mb-2 font-semibold">{title}</h3>
      {!items.length && !shipped?.length && <p className="text-muted">Nothing added yet.</p>}
      {!!shipped?.length && (
        <div className="mb-4">
          <PhotoGrid hashes={shipped} orderId={order.id} alt="Proof of shipping" />
          <p className="mt-1 text-sm text-muted">Added when shipping. Fingerprint saved on Stellar.</p>
        </div>
      )}
      {items.map((e) => (
        <div key={e.photo} className="mb-4">
          <PhotoGrid hashes={[e.photo]} orderId={order.id} alt={e.caption || "Evidence"} />
          <p className="mt-1">{e.caption}</p>
          <p className="text-sm text-muted">{day(e.at)}</p>
        </div>
      ))}
    </div>
  );
}

export function Evidence({ order, role, reload }: { order: FullOrder; role: Role; reload(): void }) {
  const [photos, setPhotos] = useState<string[]>([]);
  const [caption, setCaption] = useState("");
  const { busy, error, run } = useTask();
  const all = order.evidence ?? [];
  const shipment: ShipmentDetails | null = order.shipment ? JSON.parse(order.shipment) : null;
  const canAdd = (role === "buyer" || role === "supplier") && (order.status === "Shipped" || order.status === "Disputed");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run("add", async () => {
      await api(`/orders/${order.id}/evidence`, "POST", { photos, caption });
      setPhotos([]);
      setCaption("");
      reload();
    });
  };
  return (
    <section className="panel p-6">
      <h2 className="text-xl">Evidence</h2>
      <p className="mt-1 mb-4 text-muted">Only the buyer and supplier can see this, and the arbiter if there's a dispute.</p>
      <div className="grid gap-6 sm:grid-cols-2">
        <Side title="From the supplier" order={order} items={all.filter((e) => e.author === order.supplier)} shipped={shipment?.photos} />
        <Side title="From the buyer" order={order} items={all.filter((e) => e.author === order.buyer)} />
      </div>
      {canAdd && (
        <form onSubmit={submit} className="mt-2 space-y-4 border-t border-line pt-4">
          <PhotoPicker label={role === "buyer" ? "Add photos of what arrived" : "Add a waybill or delivery receipt"}
            hint={role === "buyer" ? "Show the packaging, the labels and any damage." : "Make sure the date and tracking number can be read."}
            value={photos} onChange={setPhotos} />
          {photos.length > 0 && (
            <>
              <Field label="What does this show? (optional)"><input className="input" maxLength={200} value={caption} onChange={(e) => setCaption(e.target.value)} /></Field>
              <p className="text-sm text-muted">Evidence can't be removed once it's added.</p>
              <button className="btn btn-main" disabled={!!busy}>{busy ? "Adding evidence…" : "Add evidence"}</button>
            </>
          )}
          {error && <Notice>{error}</Notice>}
        </form>
      )}
    </section>
  );
}
