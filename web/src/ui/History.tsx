import type { ChainEvent, Config, Status } from "../lib/api";
import { day, short } from "./parts";

const WORDS: Record<Status, string> = {
  Funded: "Buyer locked the payment", Accepted: "Supplier accepted the order", Shipped: "Supplier shipped the goods",
  Disputed: "Dispute opened", Released: "Supplier was paid", Refunded: "Buyer was refunded", Resolved: "Arbiter settled the dispute",
};

export function TxLink({ config, hash }: { config: Config; hash: string }) {
  if (config.network === "local") return <code className="text-sm" title={hash}>{short(hash)}</code>;
  const net = config.network === "testnet" ? "testnet" : "public";
  return (
    <a className="text-brand underline underline-offset-2" target="_blank" rel="noreferrer"
      href={`https://stellar.expert/explorer/${net}/tx/${hash}`}>View transaction {short(hash)}</a>
  );
}

export function History({ events, config }: { events: ChainEvent[]; config: Config }) {
  if (!events.length) return <p className="text-muted">The network no longer keeps this order's step-by-step history.</p>;
  return (
    <ol className="space-y-3">
      {events.map((e) => (
        <li key={e.tx_hash + e.status} className="border-l-3 border-brand pl-4">
          <p className="font-semibold">{WORDS[e.status]}</p>
          <p className="text-sm text-muted">{day(e.at)}</p>
          <TxLink config={config} hash={e.tx_hash} />
        </li>
      ))}
    </ol>
  );
}
