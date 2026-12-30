import { type FormEvent, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../lib/api";
import { demoWallets, onPhone, thisBrowser } from "../lib/wallet";
import { useSession } from "../session";
import { Field, Notice, useTask } from "./parts";

function EmailSignIn() {
  const { signInEmail } = useSession();
  const go = useNavigate();
  const { busy, error, run } = useTask();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run("email", async () => {
      if (sent === null) {
        setSent((await api<{ test_code: string }>("/auth/email", "POST", { email, device: thisBrowser() })).test_code);
      } else {
        const profile = await signInEmail(email, code);
        if (!profile.name) go("/profile");
      }
    });
  };
  return (
    <form onSubmit={submit} className="mt-5 space-y-4">
      {sent === null ? (
        <Field label="Make up an email address" hint="This is a test, so please don't use your real one."><input className="input" type="email" required autoComplete="off" placeholder="shop@example.com" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      ) : (
        <>
          <p className="rounded-md border-2 border-amber bg-amber-tint p-4">
            Test only: no email is sent. Your code is <strong className="num">{sent}</strong>.
          </p>
          <Field label={`Code for ${email}`}><input className="input num" required inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} /></Field>
        </>
      )}
      {error && <Notice>{error}</Notice>}
      <div className="flex flex-wrap gap-3">
        <button className="btn btn-main flex-1" disabled={!!busy}>
          {sent === null ? (busy ? "One moment…" : "Continue with email") : busy ? "Setting up your account…" : "Sign in"}
        </button>
        {sent !== null && <button type="button" className="btn btn-plain" disabled={!!busy} onClick={() => { setSent(null); setCode(""); }}>Start again</button>}
      </div>
      <p className="text-sm text-muted">New here? This opens an account. Only this browser can open it again. Sellar keeps its keys, so it's for test money only.</p>
    </form>
  );
}

export function SignIn() {
  const { config, signingIn, closeSignIn, signIn, appLink, cancelConnect } = useSession();
  const { busy, error, run } = useTask();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (signingIn) ref.current?.showModal();
    else ref.current?.close();
  }, [signingIn]);

  return (
    <dialog ref={ref} onClose={() => { cancelConnect(); closeSignIn(); }} aria-labelledby="signin-title"
      className="m-auto w-[min(28rem,calc(100%-2rem))] rounded-lg bg-paper p-6 text-ink">
      <div className="flex items-start justify-between gap-4">
        <h2 id="signin-title" className="text-2xl">{config?.easy ? "Sign in" : "Sign in with your wallet"}</h2>
        <button type="button" className="btn btn-plain" onClick={closeSignIn}>Close</button>
      </div>
      {config?.easy && signingIn && (
        <>
          <EmailSignIn />
          <h3 className="mt-6 border-t border-line pt-5 text-lg">Already have a Stellar wallet?</h3>
        </>
      )}
      <p className="mt-2 text-muted">You sign a short message to prove the wallet is yours. It doesn't move money.</p>
      {appLink ? (
        <div className="mt-5 rounded-md border-2 border-brand bg-brand-tint p-4">
          <p>Approve the request in Varial. It must be on <strong>Test Net</strong>.</p>
          <div className="mt-3 flex flex-wrap gap-3">
            <a className="btn btn-main" href={appLink}>Open Varial</a>
            <button type="button" className="btn btn-plain" onClick={cancelConnect}>Cancel</button>
          </div>
        </div>
      ) : (
        <>
          <button type="button" className={`btn ${config?.easy ? "btn-plain" : "btn-main"} mt-5 w-full`} disabled={!!busy}
            onClick={() => run("varial", () => signIn())}>
            {busy === "varial" ? "Waiting for Varial…" : "Continue with Varial"}
          </button>
          <p className="mt-2 text-center text-sm text-muted">
            {onPhone() ? "On a phone, this works best in the browser inside the Varial app." : "Varial used to be called Freighter."}
          </p>
        </>
      )}
      {error && <div className="mt-4"><Notice>{error}</Notice></div>}
      {demoWallets.length > 0 && (
        <div className="mt-6 border-t border-line pt-5">
          <h3 className="text-lg">Or try a demo wallet</h3>
          <p className="text-sm text-muted">Shared test wallets with play money.</p>
          <ul className="mt-3 space-y-2">
            {demoWallets.map((d, i) => (
              <li key={d.label}>
                <button type="button" disabled={!!busy} onClick={() => run(d.label, () => signIn(i))}
                  className="w-full rounded-md border border-line px-4 py-3 text-left enabled:hover:border-brand enabled:hover:bg-brand-tint">
                  <span className="block font-semibold">{d.label}</span>
                  <span className="block text-sm text-muted">{d.hint}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </dialog>
  );
}

export function NeedsSignIn({ why }: { why: string }) {
  const { askSignIn } = useSession();
  return (
    <div className="panel mx-auto max-w-lg p-8 text-center">
      <h1 className="text-2xl">Sign in to continue</h1>
      <p className="mt-2 text-muted">{why}</p>
      <button type="button" className="btn btn-main mt-5" onClick={askSignIn}>Sign in</button>
    </div>
  );
}
