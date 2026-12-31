-- Everything here is paperwork. Money and order status live in the contract;
-- orders, events and sync_state are only a copy of it and can be rebuilt.

create table if not exists challenges (
    nonce text primary key,
    address text not null,
    message text not null,
    expires double precision not null
);
create index if not exists challenges_expires on challenges (expires);

create table if not exists sessions (
    token_hash text primary key,
    address text not null,
    expires double precision not null
);
create index if not exists sessions_expires on sessions (expires);

create table if not exists profiles (
    address text primary key,
    name text not null,
    country text not null,
    city text not null,
    about text not null,
    role text not null check (role in ('buyer', 'supplier'))
);

create table if not exists listings (
    id text primary key,
    supplier text not null references profiles (address),
    title text not null,
    description text not null,
    category text not null,
    unit text not null,
    unit_price text not null, -- exact decimal, kept as written
    min_quantity integer not null check (min_quantity > 0),
    lead_days integer not null check (lead_days > 0),
    active boolean not null default true,
    created_at double precision not null
);
create index if not exists listings_market on listings (created_at desc) where active;
create index if not exists listings_supplier on listings (supplier);
alter table listings add column if not exists photos text[] not null default '{}';
create index if not exists listings_photos on listings using gin (photos);

-- Who uploaded each photo. The files are kept in file storage, named by hash.
create table if not exists photos (
    hash text not null,
    owner text not null,
    size integer not null,
    created_at double precision not null,
    primary key (hash, owner)
);
create index if not exists photos_owner on photos (owner, created_at);

create table if not exists terms (
    terms_hash text primary key,
    document text not null, -- the exact text that was hashed, so never json
    listing_id text not null references listings (id),
    title text not null,
    buyer text not null,
    supplier text not null,
    amount text not null,
    deliver_by bigint not null,
    inspection_secs bigint not null,
    receipt_key text not null,
    created_at double precision not null
);

-- No foreign key to terms: anyone can place an order on the contract directly.
create table if not exists orders (
    id bigint primary key,
    buyer text not null,
    supplier text not null,
    amount text not null, -- can exceed 64 bits on the chain
    fee_bps integer not null,
    terms_hash text not null,
    shipment_hash text,
    deliver_by bigint not null,
    inspection_secs bigint not null,
    created_at bigint not null,
    updated_at bigint not null,
    status text not null,
    paid_supplier text not null,
    paid_buyer text not null,
    paid_fee text not null,
    has_terms boolean not null
);
create index if not exists orders_buyer on orders (buyer, created_at desc);
create index if not exists orders_supplier on orders (supplier, created_at desc);
create index if not exists orders_disputed on orders (created_at desc) where status = 'Disputed';

create table if not exists events (
    id text primary key,
    order_id bigint not null,
    status text not null,
    tx_hash text not null,
    ledger bigint not null,
    at text not null
);
create index if not exists events_order on events (order_id, id);

create table if not exists shipments (
    order_id bigint not null,
    shipment_hash text not null,
    document text not null,
    primary key (order_id, shipment_hash)
);

create table if not exists statements (
    id bigint generated always as identity primary key,
    order_id bigint not null,
    author text not null,
    body text not null,
    created_at double precision not null
);
create index if not exists statements_order on statements (order_id, created_at);

-- When several arbiters must agree: each one's latest signed split. Stellar checks
-- the signatures, so a row here can't move money by itself.
create table if not exists decisions (
    order_id bigint not null,
    author text not null,
    to_buyer text not null,
    nonce text not null, -- a signed 64-bit number, too big for JavaScript
    expires_ledger bigint not null,
    signature text not null,
    created_at double precision not null,
    primary key (order_id, author)
);

create table if not exists evidence (
    id bigint generated always as identity primary key,
    order_id bigint not null,
    author text not null,
    photo text not null,
    caption text not null,
    created_at double precision not null,
    unique (order_id, author, photo)
);

create table if not exists sync_state (
    name text primary key,
    cursor text not null
);

-- People who signed up with an email address. Test networks only: see easy.py.
-- `who` is always scrambled with a key that is not in the database, so the email
-- address itself is never stored.
create table if not exists email_accounts (
    who text primary key,
    device_hash text not null, -- only the browser that made the account can open it
    address text not null unique,
    secret text not null, -- locked with the same kind of key
    created_at double precision not null
);

create table if not exists email_sign_ins (
    who text primary key,
    code_hash text not null,
    expires double precision not null,
    tries integer not null
);

-- What each visitor did today, to stop anyone overloading the test version.
create table if not exists uses (
    id bigserial primary key,
    kind text not null,
    who text not null,
    at double precision not null
);
create index if not exists uses_kind on uses (kind, at);

-- Pretend payments in local money. The dollars behind them move on the test network.
create table if not exists payments (
    id text primary key,
    address text not null,
    kind text not null check (kind in ('in', 'out')),
    amount text not null, -- dollars, in units of 0.0000001
    country text not null,
    currency text not null,
    local_amount text not null,
    rate text not null,
    method text not null,
    status text not null check (status in ('pending', 'done', 'failed', 'unknown')),
    tx_hash text,
    created_at double precision not null
);
create index if not exists payments_address on payments (address, created_at desc);
