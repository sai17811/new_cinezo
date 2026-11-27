-- Each theatre takes its customers' payments in its own Razorpay account.
-- Cinezo never holds order money: no commission, no transfers to stores, no payouts.
create table theatre_gateways(
 theatre_id uuid primary key references theatres,
 provider text not null default 'razorpay' check(provider='razorpay'),
 key_id text not null check(key_id ~ '^rzp_(test|live)_[A-Za-z0-9]+$'),
 key_secret text not null,     -- sealed with CINEZO_SECRETS_KEY, never returned by the API
 webhook_secret text not null, -- sealed
 mode text not null check(mode in ('test','live')),
 verified_at timestamptz,      -- when Razorpay last accepted the keys (null in the local preview)
 connected_by uuid references staff,
 updated timestamptz not null default now(),
 last_webhook timestamptz
);

-- Webhooks arrive on a per-theatre URL and are checked with that theatre's secret.
alter table webhook_inbox add column theatre_id uuid references theatres;

-- New stores and orders follow the subscription model by default.
alter table stores alter column fee_bps set default 0;
alter table stores alter column agreement set default 'subscription';
alter table stores alter column account_ref set default 'theatre';
alter table stores alter column verified set default true;
update stores set fee_bps=0, verified=true;
alter table orders alter column fee set default 0;
alter table orders alter column agreement set default 'subscription';
alter table orders alter column account_ref set default 'theatre';

-- Movements now only carry refunds paid back from the theatre's account; there is nothing to transfer.
delete from service_flags where name='transfers';
