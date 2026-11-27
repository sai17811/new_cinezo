-- Offers that theatres create and run themselves; no Cinezo approval.
-- One offer applies per order: the best one the order qualifies for.
create table promotions(
 id uuid primary key default gen_random_uuid(),
 theatre_id uuid not null references theatres,
 store_id uuid, -- null = every store in the theatre
 name text not null check(length(name) between 1 and 80),
 code text check(code ~ '^[A-Z0-9]{3,20}$'), -- null = applies automatically, no code needed
 kind text not null check(kind in ('percent','flat')),
 value integer not null check(value>0), -- percent: 1-90; flat: paise
 max_discount integer check(max_discount>0), -- cap for percent offers
 min_order integer not null default 0 check(min_order>=0),
 starts timestamptz not null default now(),
 ends timestamptz,
 usage_limit integer check(usage_limit>0),
 active boolean not null default true,
 created_by uuid references staff,
 created timestamptz not null default now(),
 check(kind<>'percent' or value<=90),
 check(ends is null or ends>starts),
 foreign key(store_id,theatre_id) references stores(id,theatre_id)
);
create unique index promotions_code on promotions(theatre_id,code) where code is not null;
create index promotions_live on promotions(theatre_id) where active;

-- Orders keep the full price, the discount and the offer used. total stays what the customer pays.
alter table orders add column subtotal integer;
alter table orders add column discount integer not null default 0 check(discount>=0);
alter table orders add column promotion_id uuid references promotions;
alter table orders add constraint orders_discount_total check(subtotal is null or (discount<subtotal and total=subtotal-discount));
create index orders_promotion on orders(promotion_id) where promotion_id is not null;

-- Each line's share of the discount, so GST is charged on the discounted price.
alter table order_lines add column discount_paise integer not null default 0 check(discount_paise>=0);
