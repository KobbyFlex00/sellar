import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { photoUrl } from "../lib/api";
import { explain } from "../lib/chain";
import { loadPhoto, uploadPhoto } from "../lib/photos";
import { Notice, ShippingMark } from "./parts";

const FRAME = "overflow-hidden rounded-md border border-line bg-mist";

/** A photo whose contents are checked against its hash before it is shown. */
export function CheckedPhoto({ hash, orderId, alt }: { hash: string; orderId?: number; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let made: string | undefined;
    setUrl(null);
    setError(null);
    loadPhoto(hash, orderId).then(
      (blob) => { if (live) setUrl(made = URL.createObjectURL(blob)); },
      (e) => { if (live) setError(explain(e)); },
    );
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [hash, orderId]);
  if (error) return <div className={`${FRAME} grid aspect-square place-items-center p-3 text-center text-sm text-clay`}>{error}</div>;
  if (!url) return <div role="status" className={`${FRAME} grid aspect-square place-items-center text-sm text-muted`}>Loading photo…</div>;
  return (
    <a href={url} target="_blank" rel="noreferrer" title="Open full size" className={`${FRAME} block`}>
      <img src={url} alt={alt} className="aspect-square w-full object-contain" />
    </a>
  );
}

export function PhotoGrid({ hashes, orderId, alt }: { hashes: string[]; orderId?: number; alt: string }) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {hashes.map((h, i) => <li key={h}><CheckedPhoto hash={h} orderId={orderId} alt={hashes.length > 1 ? `${alt}, photo ${i + 1}` : alt} /></li>)}
    </ul>
  );
}

/** The picture at the top of a market card. */
export function CardPhoto({ hash, name, city }: { hash?: string; name: string | null; city: string | null }) {
  return (
    <div className="grid h-48 place-items-center overflow-hidden rounded-t-lg border-b border-line bg-mist">
      {hash ? <img src={photoUrl(hash)} alt="" loading="lazy" className="h-48 w-full object-cover" /> : (
        <div className="text-center text-sm text-muted"><div className="flex justify-center"><ShippingMark name={name} city={city} /></div>No photo yet</div>
      )}
    </div>
  );
}

/** The large photo on a product page, with the others to switch between. */
export function Gallery({ hashes, title }: { hashes: string[]; title: string }) {
  const [shown, setShown] = useState(0);
  if (!hashes.length) return <Notice kind="info">The supplier hasn't added a photo of this product yet.</Notice>;
  const current = hashes[shown] ?? hashes[0];
  return (
    <div>
      <a href={photoUrl(current)} target="_blank" rel="noreferrer" title="Open full size" className={`${FRAME} block`}>
        <img src={photoUrl(current)} alt={`${title}, photo ${shown + 1} of ${hashes.length}`} className="aspect-[4/3] w-full object-contain" />
      </a>
      {hashes.length > 1 && (
        <div className="mt-3 flex gap-3">
          {hashes.map((h, i) => (
            <button key={h} type="button" aria-label={`Show photo ${i + 1}`} aria-pressed={i === shown} onClick={() => setShown(i)}
              className={`size-18 overflow-hidden rounded-md border-2 ${i === shown ? "border-brand" : "border-line"}`}>
              <img src={photoUrl(h)} alt="" className="size-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Choose photos. Each uploads straight away; `value` holds their hashes. */
export function PhotoPicker({ label, hint, value, onChange, max = 4 }: {
  label: string; hint: string; value: string[]; onChange(hashes: string[]): void; max?: number;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Shown from this device, as an upload stays private until it is used.
  const previews = useRef(new Map<string, string>());
  useEffect(() => () => previews.current.forEach((url) => URL.revokeObjectURL(url)), []);

  async function add(e: ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const files = [...(input.files ?? [])];
    const room = max - value.length;
    setBusy(true);
    setError(files.length > room ? `You can add up to ${max} photos, so only the first ${room} ${room === 1 ? "was" : "were"} used.` : null);
    let hashes = value;
    try {
      for (const file of files.slice(0, room)) {
        const hash = await uploadPhoto(file);
        if (hashes.includes(hash)) continue;
        previews.current.set(hash, URL.createObjectURL(file));
        onChange(hashes = [...hashes, hash]);
      }
    } catch (problem) {
      setError(explain(problem));
    } finally {
      setBusy(false);
      input.value = ""; // so the same file can be chosen again
    }
  }

  return (
    <fieldset disabled={busy}>
      <legend className="mb-1 font-semibold">{label}</legend>
      <div className="flex flex-wrap gap-3">
        {value.map((h, i) => (
          <div key={h} className="w-24">
            <img src={previews.current.get(h) ?? photoUrl(h)} alt={`Photo ${i + 1}`} className={`${FRAME} size-24 object-cover`} />
            <button type="button" className="mt-1 min-h-8 text-sm underline" aria-label={`Remove photo ${i + 1}`} onClick={() => onChange(value.filter((x) => x !== h))}>Remove</button>
          </div>
        ))}
        {value.length < max && (
          <label className="grid size-24 cursor-pointer place-items-center rounded-md border-2 border-dashed border-line text-center text-sm font-semibold focus-within:outline-3 focus-within:outline-brand hover:border-brand">
            {busy ? "Adding…" : "Add photo"}
            <input type="file" accept="image/*" multiple={max > 1} className="sr-only" onChange={(e) => void add(e)} />
          </label>
        )}
      </div>
      <p className="mt-1 text-sm text-muted">{hint}</p>
      {error && <div className="mt-2"><Notice>{error}</Notice></div>}
    </fieldset>
  );
}
