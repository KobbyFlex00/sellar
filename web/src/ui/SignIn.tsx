import { useEffect, useRef } from "react";
import { demoWallets, onPhone } from "../lib/wallet";
import { useSession } from "../session";
import { Notice, useTask } from "./parts";

export function SignIn() {
  const { signingIn, closeSignIn, signIn, appLink, cancelConnect } = useSession();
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
        <h2 id="signin-title" className="text-2xl">Sign in with your wallet</h2>
        <button type="button" className="btn btn-plain" onClick={closeSignIn}>Close</button>
      </div>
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
          <button type="button" className="btn btn-main mt-5 w-full" disabled={!!busy}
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
