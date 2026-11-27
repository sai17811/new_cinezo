-- Customers order from the whole theatre in one cart and pay the theatre once.
-- Each counter still gets its own order with only the items it makes.
create table baskets(
 id uuid primary key default gen_random_uuid(),
 theatre_id uuid not null references theatres,
 seat_id uuid references seats,
 method text not null check(method in ('seat','pickup')),
 deliver_at text not null default 'now' check(deliver_at in ('now','interval')),
 key_hash text unique not null,
 request_hash text not null,
 tracking_hash text not null,
 subtotal integer not null check(subtotal>0),
 discount integer not null default 0 check(discount>=0),
 total integer not null check(total>0),
 promotion_id uuid references promotions,
 created timestamptz not null default now(),
 check(total=subtotal-discount)
);
alter table orders add column basket_id uuid references baskets;
create index orders_basket on orders(basket_id) where basket_id is not null;

-- "At the interval": paid orders wait in HELD until staff release them when the interval starts.
alter table orders add column deliver_at text not null default 'now' check(deliver_at in ('now','interval'));
alter table orders drop constraint orders_state_check;
alter table orders add constraint orders_state_check check(state in
 ('PENDING_PAYMENT','HELD','RECEIVED','PREPARING','READY','OUT_FOR_DELIVERY','DELIVERED','COLLECTED','EXPIRED','CANCELLED'));

-- One Razorpay order per basket. Its payment is recorded once per counter order;
-- gateway_ref keeps the real Razorpay payment id for refunds.
create table basket_gateway_orders(
 basket_id uuid primary key references baskets,
 provider_order text unique,
 status text not null check(status in ('creating','ready','held')),
 checked timestamptz not null default now()
);
alter table payments add column gateway_ref text;

-- Sizes (pick one) and add-ons (pick any), priced as a change to the item's base price.
create table item_options(
 id uuid primary key default gen_random_uuid(),
 item_id uuid not null references items,
 kind text not null check(kind in ('size','addon')),
 name text not null check(length(name) between 1 and 40),
 price_delta integer not null default 0 check(price_delta between -1000000 and 1000000),
 position integer not null default 0,
 available boolean not null default true,
 unique(item_id,kind,name)
);
create index item_options_item on item_options(item_id,kind,position);

-- The same item can now appear twice in an order with different options.
alter table order_lines drop constraint order_lines_pkey;
alter table order_lines add column id bigint generated always as identity primary key;
alter table order_lines add column options jsonb not null default '[]';
