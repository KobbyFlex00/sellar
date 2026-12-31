# Sellar: design and build plan

Trade beyond borders. A buyer in one country pays a supplier in another through an
escrow contract on Stellar, so neither has to trust the other first.

## Why Sellar, out of the 16 concepts

Rated 1 (weak) to 5 (strong). These are judgement calls, not measurements.

| Concept | Needs a blockchain | Clear 3-minute demo | Buildable in a hackathon | Local fit (GH/NG) | Total |
|---|---|---|---|---|---|
| **Sellar** | 5 | 5 | 4 | 5 | **19** |
| WorkTrust | 5 | 4 | 4 | 4 | 17 |
| TrustBuy | 4 | 4 | 3 | 5 | 16 |
| PayProof | 3 | 4 | 5 | 4 | 16 |
| AgroLink | 4 | 4 | 3 | 5 | 16 |
| GroupVault | 4 | 3 | 4 | 4 | 15 |
| SalaryStream | 4 | 4 | 4 | 3 | 15 |
| DiasporaDirect / EduFund / MedTrust | 3 | 4 | 4 | 4 | 15 |
| FundTrace | 3 | 3 | 4 | 4 | 14 |
| ShieldPay | 3 | 4 | 3 | 4 | 14 |
| CyberVault | 5 | 4 | 2 | 2 | 13 |
| InvoiceX | 4 | 3 | 2 | 4 | 13 |
| StellarGuard | 4 | 3 | 1 | 3 | 11 |
| OmniVault | 2 | 3 | 2 | 3 | 10 |

The bill-paying ideas depend on verifying schools and hospitals, which a
hackathon team cannot do. Sellar also absorbs PayProof's best feature: a public
receipt page that checks itself against the chain.

## Goals

1. The full page-10 workflow works with real contract calls: list, order, fund,
   accept, ship, confirm, settle, receipt.
2. Money is never stuck because one trading party goes silent.
3. A receipt can be checked by anyone without trusting Sellar's server.

## Not in scope

Real currency conversion (simulated, see the README), logistics integrations, business (KYB) verification, mainnet.
The app never claims regulatory compliance or live USDC settlement.

## Approaches considered

| Approach | Trade-off |
|---|---|
| Classic claimable balances | No custom contract, but no dispute split or on-chain reputation |
| Everything on-chain, no server | Purest, but listings and search get slow and costly |
| **Escrow on-chain, catalogue off-chain (chosen)** | Two systems to keep in step, solved by treating the chain as the truth |

The stack is the team's: React + Tailwind, Flask, Rust/Soroban, Varial
(formerly Freighter),
Stellar Testnet and Vercel. Two changes for free hosting: Neon Postgres replaces
MongoDB, and the API runs on Vercel beside the website instead of on Render.

## Architecture

    Browser (React) ---- signs with Varial -------> Escrow contract (Soroban)
       |                                                 ^
       | listings, profiles, order terms                 | reads state only
       v                                                 |
    Flask API ------------------------------------------- 
       |
    Postgres (Neon)

- The API holds no keys and cannot move funds.
- The API stores the exact terms text; the contract stores its SHA-256 hash.
  Any later edit to the terms is detectable.
- The API never takes the browser's word for order status. It reads the contract
  and matches orders to drafts by terms hash, so a closed tab loses nothing.
- An order's number comes from its terms hash, not a shared counter. Stellar
  transactions declare what they will write before they run, so with a counter
  two orders placed in the same few seconds would clash and one would fail. This
  also means the same agreement can't be paid for twice.

## Escrow rules

    Funded --accept--> Accepted --ship--> Shipped --confirm--> Released
      |                   |                  |
      | cancel (buyer)    | deadline missed  | dispute (either party)
      | decline (supplier)| refund (buyer)   v
      v                   v               Disputed --resolve--> Resolved
    Refunded           Refunded              (arbiter splits the funds)

| Situation | Rule |
|---|---|
| Supplier never accepts | Buyer can cancel at any time before acceptance |
| Supplier accepts, never ships | Buyer is refunded after the delivery deadline |
| Supplier ships, buyer goes silent | Supplier can claim once deadline + inspection window has passed |
| Goods wrong or missing | Buyer disputes before the money is released; the arbiter splits it |
| Platform fee | 1%, taken only from what the supplier receives, fixed when the order is made |

## Known limits

- **The arbiters are trusted.** They can only split a disputed order between its own
  buyer and supplier, never take funds elsewhere. If they never act, a disputed
  order stays locked. The contract knows one arbiter account. That account can be
  shared so two of three people must sign the same split, which Stellar checks.
  Our server only passes the signatures along. An approval can't be withdrawn, but
  it stops working after about a week.
- **Photos are evidence, not proof.** Product photos are named by their SHA-256
  hash, and those hashes are part of the signed agreement, so a supplier can't
  swap them after a sale. Waybill photos are fixed the same way by the shipment
  hash. Photos added later carry only our server's date. The case summary sorts
  facts into confirmed, claimed and missing, and leaves the decision to the
  arbiter.
- **"Shipped" is a claim, not proof.** The inspection window and dispute exist
  because the chain cannot see a parcel.
- **Reputation can be farmed** by trading with yourself. It needs KYB to be
  meaningful in production.
- The test dollar is a free token with no value.

## Build order

1. Escrow and test-token contracts, with tests for every rule above
2. API: wallet sign-in, profiles, listings, orders, chain sync
3. Web app: market, order, trade timeline, dispute, receipt
4. End-to-end run on a local Stellar network
5. Testnet deployment (done 29 December 2026; addresses are in the README)
6. Hosting the API and website
