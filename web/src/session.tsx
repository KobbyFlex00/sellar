import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, type Config, type Country, logout, type Profile, setExpiredHandler, setToken } from "./lib/api";
import { balance as readBalance } from "./lib/chain";
import { about as aboutLocal, guessCountry } from "./lib/currency";
import { demoWallets, onPhone, openDemo, openEmail, openVarial, thisBrowser, type Wallet } from "./lib/wallet";

type Session = {
  config: Config | null;
  configError: string | null;
  wallet: Wallet | null;
  profile: Profile | null;
  balance: bigint | null;
  signingIn: boolean;
  /** While Varial's phone app is being asked to connect: the link that opens it. */
  appLink: string | null;
  cancelConnect(): void;
  askSignIn(): void;
  closeSignIn(): void;
  /** `demo` is an index into demoWallets; leave it out for Varial. */
  signIn(demo?: number): Promise<void>;
  /** Finish signing in with the code for an email address. */
  signInEmail(email: string, code: string): Promise<Profile>;
  signOut(): void;
  /** Whose money to show prices in: your own country, or the one a visitor picked. */
  country: Country | undefined;
  pickCountry(code: string): void;
  /** Roughly what dollars are worth in that money. Null for dollars, or without a rate. */
  about(stroops: bigint): string | null;
  setProfile(p: Profile): void;
  refreshBalance(): Promise<void>;
};

const Context = createContext<Session | null>(null);
const STORE = "sellar.session";
const COUNTRY = "sellar.country";
/** `app` is the address connected through Varial's phone app, `email` belongs to an email account at `kept`. */
type Saved = { token: string; demo?: number; app?: string; email?: string; kept?: string };

// Loaded only when a phone needs it, to keep the site light for everyone else.
const phoneApp = () => import("./lib/walletconnect");

export function useSession(): Session {
  const value = useContext(Context);
  if (!value) throw new Error("useSession must be used inside SessionProvider");
  return value;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<Config | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [rates, setRates] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState(() => localStorage.getItem(COUNTRY));
  const pickCountry = useCallback((code: string) => {
    localStorage.setItem(COUNTRY, code);
    setPicked(code);
  }, []);
  const country = useMemo(() => {
    const all = config?.countries ?? [];
    return all.find((c) => c.name === profile?.country) ?? all.find((c) => c.code === picked) ?? guessCountry(all);
  }, [config, profile, picked]);
  const about = useCallback(
    (stroops: bigint) => (country ? aboutLocal(stroops, country.currency, Number(rates[country.currency])) : null),
    [country, rates],
  );

  const [appLink, setAppLink] = useState<string | null>(null);
  const connecting = useRef<AbortController | null>(null);
  const cancelConnect = useCallback(() => connecting.current?.abort(), []);

  const signOut = useCallback(() => {
    const saved: Saved | null = JSON.parse(sessionStorage.getItem(STORE) ?? "null");
    const app = saved?.app;
    if (app) void phoneApp().then((m) => m.disconnectVarialApp(app)).catch(() => undefined);
    sessionStorage.removeItem(STORE);
    setToken(null);
    setWallet(null);
    setProfile(null);
    setBalance(null);
    if (saved?.token) void logout(saved.token);
  }, []);

  useEffect(() => {
    setExpiredHandler(signOut);
    // Without rates the site still works, just in dollars only.
    api<{ rates: Record<string, string> }>("/rates").then((r) => setRates(r.rates), () => undefined);
    api<Config>("/config")
      .then(async (loaded) => {
        // Restore before showing the app, so signed-in pages don't flash.
        const saved: Saved | null = JSON.parse(sessionStorage.getItem(STORE) ?? "null");
        if (saved) {
          try {
            const demo = saved.demo === undefined ? undefined : demoWallets[saved.demo];
            const opened = saved.email && saved.kept ? openEmail(saved.kept, saved.email)
              : demo ? openDemo(demo, loaded.passphrase)
              : saved.app ? await (await phoneApp()).resumeVarialApp(loaded.passphrase, saved.app)
              : await openVarial(loaded.passphrase);
            setToken(saved.token);
            const me = await api<Profile>("/me");
            if (me.address !== opened.address) throw new Error("The wallet changed");
            setWallet(opened);
            setProfile(me);
          } catch {
            signOut();
          }
        }
        setConfig(loaded);
      })
      .catch((e: Error) => setConfigError(e.message));
  }, [signOut]);

  const signIn = useCallback(
    async (demo?: number) => {
      if (!config) return;
      const app = demo === undefined && onPhone();
      let opened: Wallet;
      if (app) {
        connecting.current = new AbortController();
        try {
          opened = await (await phoneApp()).connectVarialApp(config.passphrase, (link) => {
            setAppLink(link);
            location.href = link; // the button on screen is the fallback if this is blocked
          }, connecting.current.signal);
        } finally {
          setAppLink(null);
        }
      } else {
        opened = demo === undefined ? await openVarial(config.passphrase) : openDemo(demoWallets[demo], config.passphrase);
      }
      const challenge = await api<{ nonce: string; message: string }>("/auth/challenge", "POST", {
        address: opened.address,
      });
      const signature = await opened.signMessage(challenge.message);
      const result = await api<{ token: string; profile: Profile }>("/auth/verify", "POST", {
        nonce: challenge.nonce,
        signature,
      });
      const saved: Saved = { token: result.token, demo, app: app ? opened.address : undefined };
      sessionStorage.setItem(STORE, JSON.stringify(saved));
      setToken(result.token);
      setBalance(null);
      setWallet(opened);
      setProfile(result.profile);
      setSigningIn(false);
    },
    [config],
  );

  const signInEmail = useCallback(async (email: string, code: string) => {
    const result = await api<{ token: string; address: string; profile: Profile }>("/auth/email/verify", "POST", { email, code, device: thisBrowser() });
    const saved: Saved = { token: result.token, email, kept: result.address };
    sessionStorage.setItem(STORE, JSON.stringify(saved));
    setToken(result.token);
    setBalance(null);
    setWallet(openEmail(result.address, email));
    setProfile(result.profile);
    setSigningIn(false);
    return result.profile;
  }, []);

  const refreshBalance = useCallback(async () => {
    if (!config || !wallet) return;
    try {
      setBalance(await readBalance(config, wallet.address));
    } catch {
      setBalance(null); // shown as unknown rather than as zero
    }
  }, [config, wallet]);

  useEffect(() => void refreshBalance(), [refreshBalance]);

  const value = useMemo<Session>(
    () => ({
      config, configError, wallet, profile, balance, signingIn, appLink, cancelConnect, signIn, signInEmail, signOut, setProfile, refreshBalance,
      country, pickCountry, about,
      askSignIn: () => setSigningIn(true),
      closeSignIn: () => setSigningIn(false),
    }),
    [config, configError, wallet, profile, balance, signingIn, appLink, cancelConnect, signIn, signInEmail, signOut, refreshBalance, country, pickCountry, about],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
