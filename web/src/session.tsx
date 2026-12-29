import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, type Config, type Profile, setExpiredHandler, setToken } from "./lib/api";
import { balance as readBalance } from "./lib/chain";
import { demoWallets, openDemo, openFreighter, type Wallet } from "./lib/wallet";

type Session = {
  config: Config | null;
  configError: string | null;
  wallet: Wallet | null;
  profile: Profile | null;
  balance: bigint | null;
  signingIn: boolean;
  askSignIn(): void;
  closeSignIn(): void;
  /** `demo` is an index into demoWallets; leave it out for Freighter. */
  signIn(demo?: number): Promise<void>;
  signOut(): void;
  setProfile(p: Profile): void;
  refreshBalance(): Promise<void>;
};

const Context = createContext<Session | null>(null);
const STORE = "sellar.session";
type Saved = { token: string; demo?: number };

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

  const signOut = useCallback(() => {
    sessionStorage.removeItem(STORE);
    setToken(null);
    setWallet(null);
    setProfile(null);
    setBalance(null);
  }, []);

  useEffect(() => {
    setExpiredHandler(signOut);
    api<Config>("/config")
      .then(async (loaded) => {
        // Restore before showing the app, so signed-in pages don't flash.
        const saved: Saved | null = JSON.parse(sessionStorage.getItem(STORE) ?? "null");
        if (saved) {
          try {
            const demo = saved.demo === undefined ? undefined : demoWallets[saved.demo];
            const opened = demo ? openDemo(demo, loaded.passphrase) : await openFreighter(loaded.passphrase);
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
      const opened =
        demo === undefined
          ? await openFreighter(config.passphrase)
          : openDemo(demoWallets[demo], config.passphrase);
      const challenge = await api<{ nonce: string; message: string }>("/auth/challenge", "POST", {
        address: opened.address,
      });
      const signature = await opened.signMessage(challenge.message);
      const result = await api<{ token: string; profile: Profile }>("/auth/verify", "POST", {
        nonce: challenge.nonce,
        signature,
      });
      const saved: Saved = { token: result.token, demo };
      sessionStorage.setItem(STORE, JSON.stringify(saved));
      setToken(result.token);
      setBalance(null);
      setWallet(opened);
      setProfile(result.profile);
      setSigningIn(false);
    },
    [config],
  );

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
      config, configError, wallet, profile, balance, signingIn, signIn, signOut, setProfile, refreshBalance,
      askSignIn: () => setSigningIn(true),
      closeSignIn: () => setSigningIn(false),
    }),
    [config, configError, wallet, profile, balance, signingIn, signIn, signOut, refreshBalance],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
