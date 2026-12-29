import { useEffect, useRef } from "react";
import { demoWallets } from "../lib/wallet";
import { useSession } from "../session";
import { Notice, useTask } from "./parts";

export function SignIn() {
  const { signingIn, closeSignIn, signIn } = useSession();
  const { busy, error, run } = useTask();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (signingIn) ref.current?.showModal();
    else ref.current?.close();
  }, [signingIn]);

  return (
    <dialog ref={ref} onClose={closeSignIn} aria-labelledby="signin-title"
      className="m-auto w-[min(28rem,calc(100%-2rem))] rounded-lg bg-paper p-6 text-ink">
      <div className="flex items-start justify-between gap-4">
        <h2 id="signin-title" className="text-2xl">Sign in with your wallet</h2>
        <button type="button" className="btn btn-plain" onClick={closeSignIn}>Close</button>
      </div>
      <p className="mt-2 text-muted">You sign a short message to prove the wallet is yours. It doesn't move money.</p>
      <button type="button" className="btn btn-main mt-5 w-full" disabled={!!busy}
        onClick={() => run("freighter", () => signIn())}>
        {busy === "freighter" ? "Waiting for Freighter…" : "Continue with Freighter"}
      </button>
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
      {error && <div className="mt-4"><Notice>{error}</Notice></div>}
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
