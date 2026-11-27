-- Inventory for each store's menu items: every stock change is recorded with a reason
-- and the resulting balance, deliveries carry supplier and cost, and counts record variance.

-- Per item: when to warn (reorder level) and the weighted-average cost of the stock on hand.
alter table items add column low_stock integer not null default 10 check(low_stock>=0);
alter table items add column unit_cost integer check(unit_cost>=0); -- paise, null until a costed delivery

create table stock_deliveries(
 id uuid primary key default gen_random_uuid(),
 store_id uuid not null references stores,
 supplier text not null check(length(supplier) between 1 and 100),
 invoice text check(length(invoice)<=60),
 note text check(length(note)<=200),
 total_cost integer check(total_cost>=0),
 received_by uuid references staff,
 received_at timestamptz not null default now()
);
create index stock_deliveries_store on stock_deliveries(store_id, received_at desc);

create table stock_counts(
 id uuid primary key default gen_random_uuid(),
 store_id uuid not null references stores,
 counted_by uuid references staff,
 counted_at timestamptz not null default now(),
 items_counted integer not null check(items_counted>0),
 variance_units integer not null,   -- counted minus expected, summed
 variance_value integer,            -- the same at average cost, paise
 note text check(length(note)<=200)
);
create index stock_counts_store on stock_counts(store_id, counted_at desc);

-- The stock ledger. balance is the item's stock right after this change.
create table stock_movements(
 id bigint generated always as identity primary key,
 item_id uuid not null references items,
 store_id uuid not null references stores,
 kind text not null check(kind in ('opening','sale','cancel','delivery','wastage','count','adjustment')),
 change integer not null check(change<>0),
 balance integer not null check(balance>=0),
 unit_cost integer check(unit_cost>=0),
 order_id uuid references orders,
 delivery_id uuid references stock_deliveries,
 count_id uuid references stock_counts,
 reason text check(length(reason)<=200),
 actor uuid references staff,
 created timestamptz not null default now()
);
create index stock_movements_item on stock_movements(item_id, created desc);
create index stock_movements_store on stock_movements(store_id, kind, created desc);

-- Existing stock becomes each item's opening balance, so history adds up from day one.
insert into stock_movements(item_id,store_id,kind,change,balance,reason)
 select id,store_id,'opening',stock,stock,'Stock on hand when inventory tracking started' from items where stock>0;
