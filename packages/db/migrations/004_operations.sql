alter table movements add column checked timestamptz not null default now();
create table settlement_matches(movement_id uuid primary key references movements,provider_settlement text not null,bank_reference text not null,actor uuid references staff,matched_at timestamptz default now());
create table invites(token_hash text primary key, store_id uuid references stores, email text not null, expires timestamptz not null, issued_by uuid references staff);
