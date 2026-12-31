# Sellar

**Live on Stellar Testnet:** https://sellar-alpha.vercel.app

**Pay when it arrives.** Sellar lets a buyer in one country order from a supplier in
another without either having to trust the other first: Ghana and China, Togo and
Nigeria, the UK and Ivory Coast.
The payment is locked in a Stellar smart contract and released when the buyer
confirms delivery.

This is a test-network demo. tUSD is play money, businesses are not verified, and
nothing here is a claim of regulatory compliance.

| Part | What it does | Where |
|---|---|---|
| Escrow contract | Holds and releases the money, enforces deadlines | `contracts/escrow` |
| Test dollar | Free token for demos | `contracts/test-token` |
| API (Flask, Postgres) | Catalogue, profiles, agreements. Cannot move money | `api` |
| Web app (React, Tailwind) | Market, trades, disputes, receipts | `web` |

Buyers see product photos before they order, and those photos become part of the
signed agreement. Both sides can add photo evidence, which only they and, in a
dispute, the arbiter can see. The arbiter also gets a summary of what is
confirmed, only claimed, or missing. It never names a winner.

"My trades" counts down to each deadline that could cost you money, nearest first.
Shipments with a known delivery company link to its own tracking page.

## Trading without a wallet

People can also sign up with an email address, see prices in their own currency,
pay by mobile money, bank or card, and cash out. It covers 186 countries. They
never see a wallet or a coin, but each trade still runs on the escrow contract.

**This part is a simulation, on the test network only:**

- The mobile money, bank and card steps are pretend. A test payment partner sends
  or takes back tUSD on the test network.
- No email is sent. The sign-in code appears on the screen, so please make up an
  address. Only the browser that made an account can open it again, and the address
  is stored only in scrambled form.
- Sellar holds these accounts' keys, encrypted. The key that unlocks them is kept
  apart from the database. Wallet users still hold their own.
- Orders are priced and held in dollars. Local amounts move with the
  [exchange rate](https://www.exchangerate-api.com).
- Daily limits on sign-ups and test payments keep the free site running.

The rules, trade-offs and known limits are in [docs/DESIGN.md](docs/DESIGN.md).

## Run it on your computer

You need Docker, Node 22+, Python 3.12+, Rust, and the
[Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30+.

On Windows, keep the project in a short path such as `C:\dev\sellar`. Long paths
break the TypeScript compiler and Python's installer.

One-time setup:

```powershell
rustup target add wasm32v1-none
python -m venv api\.venv
api\.venv\Scripts\python -m pip install -r api\requirements-dev.txt
npm --prefix web install
```

Start the network, then build and deploy the contracts. The network needs a
minute or so to start before you deploy.

```powershell
docker compose up -d
stellar contract build
node web/scripts/deploy.mjs local
```

Start the API and the web app in two terminals:

```powershell
cd api; .venv\Scripts\python wsgi.py
```

```powershell
npm --prefix web run dev
```

Add the demo businesses, then open http://localhost:5173:

```powershell
node web/scripts/seed.mjs local
```

The local network forgets everything when its container is removed. After that,
run the deploy and seed steps again and restart the API and web app.

To use the contracts already on Testnet instead, skip the deploy step and create
`api/.env` with just these two lines:

```
DATABASE_URL=postgresql://sellar:sellar@127.0.0.1:5433/sellar_testnet
WEB_ORIGINS=http://localhost:5173
```

## Tests

```powershell
cargo test --workspace --lib
```

```powershell
cd api; .venv\Scripts\python -m pytest
```

The API tests need the Postgres container running. They use their own database.

```powershell
npm --prefix web test
```

With the API running, this runs four real trades at once, end to
end, including missed deadlines and a dispute:

```powershell
node web/scripts/e2e.mjs local
```

Use `testnet` instead of `local` when the API is running on Testnet.

This one trades between six countries using email accounts, from paying in to
cashing out:

```powershell
node web/scripts/e2e-email.mjs
```

## Three-minute demo

1. **Market.** Open the Ankara wax print. "Ama, in Accra, wants fabric from Lagos.
   She has never met this supplier."
2. **Order.** Sign in as Ama and review the agreement. Lock the payment. "The money
   has left Ama, but Chinedu can't touch it. Neither can we."
3. **Ship.** In a private window, sign in as Chinedu. Accept, then add a waybill number.
4. **Settle.** Back as Ama, confirm delivery. Chinedu is paid within seconds.
5. **Receipt.** Open the receipt link in a third window, signed out. "This page is
   checking itself against the network, not asking our server."
6. **If there's time:** open a dispute on a second order and split it as the
   arbiter. Where three share the job, two must approve the same split.

Use separate windows for each person. Each window keeps its own sign-in.

## Deploy to Stellar Testnet

Already live, deployed 29 December 2026:

| Contract | Address |
| --- | --- |
| Escrow | [`CAOHZOCOWLD4JOUKVU6X4POYR7VBJWUS5JLIUPDV2H2W5NM7ZQDKTYSK`](https://stellar.expert/explorer/testnet/contract/CAOHZOCOWLD4JOUKVU6X4POYR7VBJWUS5JLIUPDV2H2W5NM7ZQDKTYSK) |
| Test dollar (tUSD) | [`CBIKLVNUZTTFE6IUCQW56H6B4XGFMKECV5SY6JPIOF75IS2H673Y3R3B`](https://stellar.expert/explorer/testnet/contract/CBIKLVNUZTTFE6IUCQW56H6B4XGFMKECV5SY6JPIOF75IS2H673Y3R3B) |

To use your own wallet, use the [Varial](https://varialwallet.com) browser
extension (formerly Freighter), or open the site in the browser inside Varial's
phone app. Either way, switch Varial to **Test Net** first.

To deploy a fresh copy:

```powershell
node web/scripts/deploy.mjs testnet
```

This writes the local settings, plus `api/testnet.env` and `web/.env.production`,
which the hosted site uses.

New deployments share the arbiter account between three people, and two must agree
to settle a dispute. To change an older deployment, run this. It takes effect at
once on every site using that contract, so publish the website straight after:

```powershell
node web/scripts/arbiters.mjs testnet
```

`web/.env.production` puts the demo wallets' private keys, including the arbiters',
in the public page. That lets judges try every role, but anyone can then act as
them. Set `VITE_DEMO_WALLETS='[]'` to require Varial. The app refuses demo
wallets on mainnet.

Testnet is reset from time to time. If contracts disappear, deploy again.

## Host it for free

`vercel.json` puts the website and API in one [Vercel](https://vercel.com) project,
using Vercel Services (in beta). The data lives in a free [Neon](https://neon.com)
Postgres database. First time only:

```powershell
npx vercel login
```

```powershell
npx vercel link
```

```powershell
npx vercel integration add neon
```

The last step creates the database and saves its password in Vercel as
`DATABASE_URL`. The API makes its own tables when it starts. Photos need a private Vercel Blob
store connected to the project, which sets `BLOB_READ_WRITE_TOKEN`. Without one,
as on your computer, they are saved in `api/.photos`. Then, for every release:

```powershell
npx vercel deploy --prod
```

Email accounts are off until the project has an `EASY_KEY` secret: 64 random hex
characters. Keep it safe, because changing it locks every email account for good. On
your computer, one is made for you in `api/.easy.json`.

```powershell
python -c "import secrets; print(secrets.token_hex(32), end='')" | npx vercel env add EASY_KEY production --sensitive
```

The database sleeps when nobody is using it, so the first visit can be slower.

## Before real money

An independent contract audit, independent people as arbiters, business verification, rate
limiting on the whole API, and legal advice on holding customer funds in every
country served.

Email accounts would also need real sign-in emails, a licensed payment partner in
each country, identity checks, and professional key storage.

## Licence

[MIT](LICENSE) for Sellar's own code.

The phone wallet connection uses WalletConnect, which has
[its own licence](web/public/walletconnect-license.md): Portions © 2025 Reown,
Inc. All Rights Reserved. It is free up to 500 wallets a month.
