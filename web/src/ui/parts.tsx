import { type ReactNode, useCallback, useEffect, useState } from "react";
import type { Profile, Status } from "../lib/api";
import { explain } from "../lib/chain";
import { STATUS_LABEL, type Warning } from "../lib/trade";

/** Cargo shipping mark: a stencilled crate, after the cube in the logo, that says whose goods these are. */
export function ShippingMark({ name, city, number, size = 88 }: {
  name: string | null; city?: string | null; number?: number | string; size?: number;
}) {
  const initials = (name ?? "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 3).toUpperCase();
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" className="shrink-0 text-brand">
      <path d="M13 23 46 5M54 5 87 23" className="stroke-amber" strokeWidth="6" />
      <path d="M9 30V73L46 95M54 95 91 73V30" fill="none" stroke="currentColor" strokeWidth="4" />
      <g fill="currentColor" textAnchor="middle" fontFamily="var(--font-display)" fontWeight="700">
        <text x="50" y="56" fontSize={initials.length > 2 ? 25 : 31}>{initials}</text>
        {city && <text x="50" y="71" fontSize="9">{city.toUpperCase().slice(0, 9)}</text>}
        {number !== undefined && <text x="50" y="30" fontSize="11">{number}</text>}
      </g>
    </svg>
  );
}

const TONE: Record<Status, string> = {
  Funded: "bg-amber-tint text-amber-ink",
  Accepted: "bg-amber-tint text-amber-ink",
  Shipped: "bg-amber-tint text-amber-ink",
  Disputed: "bg-clay-tint text-clay",
  Released: "bg-brand-tint text-brand-dark",
  Refunded: "bg-mist text-muted",
  Resolved: "bg-brand-tint text-brand-dark",
};
export function StatusTag({ status }: { status: Status }) {
  return (
    <span className={`inline-block rounded px-2 py-1 text-sm font-semibold whitespace-nowrap ${TONE[status]}`}>
      {STATUS_LABEL[status]}
    </span>
  );
}

const LEVEL: Record<Warning["level"], string> = {
  calm: "text-muted",
  soon: "rounded bg-amber-tint px-2 py-1 font-semibold text-amber-ink",
  urgent: "rounded bg-clay px-2 py-1 font-semibold text-paper",
};
export function Deadline({ warning }: { warning: Warning }) {
  return <span className={`inline-block text-sm ${LEVEL[warning.level]}`}>{warning.text}</span>;
}

export function Notice({ kind = "error", children }: { kind?: "error" | "info"; children: ReactNode }) {
  const tone = kind === "error" ? "border-clay bg-clay-tint text-clay" : "border-line bg-paper text-ink";
  return (
    <div role={kind === "error" ? "alert" : "status"} className={`rounded-md border px-4 py-3 ${tone}`}>
      {children}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block font-semibold">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-sm text-muted">{hint}</span>}
    </label>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-4 border-b border-line py-2.5 last:border-0">
      <dt className="text-muted">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}

export function Loading({ what }: { what: string }) {
  return <p role="status" className="py-16 text-center text-muted">Loading {what}…</p>;
}

export function place(p: Pick<Profile, "city" | "country">): string {
  return [p.city, p.country].filter(Boolean).join(", ") || "Location not given";
}

export function day(value: number | string): string {
  const date = new Date(typeof value === "number" ? value * 1000 : value);
  return date.toLocaleString("en-GB", {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

export function short(text: string): string {
  return text.length > 14 ? `${text.slice(0, 6)}…${text.slice(-6)}` : text;
}

/** Runs one thing at a time and keeps its error for display. */
export function useTask() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (label: string, work: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await work();
    } catch (e) {
      console.error(e);
      setError(explain(e));
    } finally {
      setBusy(null);
    }
  }, []);
  return { busy, error, run };
}

export function useLoad<T>(load: () => Promise<T>, deps: unknown[], pollMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setData(null), deps);
  useEffect(() => {
    let live = true;
    const go = () =>
      load().then(
        (d) => live && (setData(d), setError(null)),
        (e: Error) => live && setError(e.message),
      );
    void go();
    const timer = pollMs ? setInterval(() => document.hidden || void go(), pollMs) : undefined;
    return () => {
      live = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, version]);
  return { data, error, reload: useCallback(() => setVersion((v) => v + 1), []) };
}
