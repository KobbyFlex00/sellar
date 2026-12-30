import { Link, NavLink, Route, Routes } from "react-router";
import { getTestMoney } from "./lib/chain";
import { formatMoney } from "./lib/money";
import { ListingPage } from "./pages/Listing";
import { Market } from "./pages/Market";
import { ProfilePage } from "./pages/Profile";
import { Receipt } from "./pages/Receipt";
import { Sell } from "./pages/Sell";
import { Trade } from "./pages/Trade";
import { Trades } from "./pages/Trades";
import { useSession } from "./session";
import { Loading, Notice, short, useTask } from "./ui/parts";
import { SignIn } from "./ui/SignIn";

function TabLink({ to, children }: { to: string; children: string }) {
  return (
    <NavLink to={to} end={to === "/"} className={({ isActive }) =>
      `flex min-h-11 items-center border-b-3 px-1 font-semibold ${isActive ? "border-brand text-brand" : "border-transparent text-muted hover:text-ink"}`}>
      {children}
    </NavLink>
  );
}

function WalletBar() {
  const { config, wallet, profile, balance, refreshBalance, askSignIn, signOut } = useSession();
  const { busy, error, run } = useTask();
  if (!config) return null;
  if (!wallet) return <button type="button" className="btn btn-main" onClick={askSignIn}>Sign in</button>;
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
      <span className="num text-right leading-tight">
        <span className="block font-semibold">{balance === null ? "Balance unavailable" : `${formatMoney(balance)} tUSD`}</span>
        <button type="button" disabled={!!busy} className="text-sm text-brand underline underline-offset-2 disabled:opacity-60"
          onClick={() => run("faucet", async () => { await getTestMoney(config, wallet); await refreshBalance(); })}>
          {busy ? "Getting test money…" : "Get test money"}
        </button>
      </span>
      <Link to="/profile" className="btn btn-plain">{profile?.name ?? short(wallet.address)}</Link>
      <button type="button" className="min-h-11 text-muted underline underline-offset-2 hover:text-ink" onClick={signOut}>Sign out</button>
      {error && <p role="alert" className="w-full text-right text-sm text-clay">{error}</p>}
    </div>
  );
}

export function App() {
  const { config, configError, wallet } = useSession();
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-8 gap-y-2 px-4 pt-3">
          <Link to="/"><img src="/logo.svg" alt="Sellar" width={113} height={44} /></Link>
          <WalletBar />
          <nav aria-label="Main" className="flex w-full gap-6">
            <TabLink to="/">Market</TabLink>
            {wallet && <TabLink to="/trades">My trades</TabLink>}
            {wallet && <TabLink to="/sell">Sell</TabLink>}
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        {configError ? <Notice>{configError}</Notice> : !config ? <Loading what="Sellar" /> : (
          <Routes>
            <Route path="/" element={<Market />} />
            <Route path="/listing/:id" element={<ListingPage />} />
            <Route path="/trades" element={<Trades />} />
            <Route path="/trades/:id" element={<Trade />} />
            <Route path="/receipt/:id/:key" element={<Receipt />} />
            <Route path="/sell" element={<Sell />} />
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="*" element={<Notice kind="info">That page doesn't exist. <Link className="underline" to="/">Go to the market</Link></Notice>} />
          </Routes>
        )}
      </main>
      <footer className="border-t border-line bg-paper">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-8 gap-y-3 px-4 py-5 text-sm text-muted">
          <img src="/logo-tagline.svg" alt="Sellar: Trade with Trust" width={165} height={64} />
          <p className="flex-1 basis-60">Test network demo. tUSD is play money with no value, and businesses shown are not verified.</p>
          <p className="basis-full text-xs">Phone wallet connection: Portions © 2025 Reown, Inc. All Rights Reserved. <a className="underline" href="/walletconnect-license.md">WalletConnect licence</a></p>
        </div>
      </footer>
      <SignIn />
    </div>
  );
}
