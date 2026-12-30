import { type FormEvent, useState } from "react";
import { api, type Profile } from "../lib/api";
import { useSession } from "../session";
import { Field, Notice, useTask } from "../ui/parts";
import { NeedsSignIn } from "../ui/SignIn";

function Form() {
  const { wallet, profile, setProfile, config, country } = useSession();
  const { busy, error, run } = useTask();
  const [saved, setSaved] = useState(false);
  const [form, setForm] = useState({
    name: profile?.name ?? "", city: profile?.city ?? "", about: profile?.about ?? "",
    country: profile?.country ?? country?.name ?? "", role: profile?.role ?? "buyer",
  });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => { setSaved(false); setForm({ ...form, [key]: e.target.value }); };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run("save", async () => { setProfile(await api<Profile>("/me", "PUT", form)); setSaved(true); });
  };
  return (
    <form onSubmit={submit} className="panel mx-auto max-w-xl space-y-4 p-6">
      <h1 className="text-3xl">Your business</h1>
      <p className="text-sm wrap-anywhere text-muted">{wallet?.email ? `Signed in as ${wallet.email}. Only this browser can open this account.` : `Wallet ${wallet!.address}`}</p>
      <Field label="Business name"><input className="input" required maxLength={80} value={form.name} onChange={set("name")} /></Field>
      <fieldset>
        <legend className="mb-1 font-semibold">I mostly want to</legend>
        <div className="flex gap-6">
          {([["buyer", "Buy"], ["supplier", "Sell and buy"]] as const).map(([value, label]) => (
            <label key={value} className="flex min-h-11 items-center gap-2"><input type="radio" name="role" value={value} checked={form.role === value} onChange={set("role")} className="size-5 accent-brand" />{label}</label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Country"><select className="input" required value={form.country} onChange={set("country")}><option value="" disabled>Choose your country</option>{config!.countries.map((c) => <option key={c.code}>{c.name}</option>)}</select></Field>
        <Field label="City"><input className="input" required maxLength={60} value={form.city} onChange={set("city")} /></Field>
      </div>
      <Field label="About (optional)" hint="Shown publicly"><textarea className="input" rows={3} maxLength={400} value={form.about} onChange={set("about")} /></Field>
      {error && <Notice>{error}</Notice>}
      {saved && <Notice kind="info">Profile saved.</Notice>}
      <button className="btn btn-main" disabled={!!busy}>{busy ? "Saving…" : "Save profile"}</button>
    </form>
  );
}

export function ProfilePage() {
  const { wallet } = useSession();
  return wallet ? <Form key={wallet.address} /> : <NeedsSignIn why="Your profile belongs to your account." />;
}
