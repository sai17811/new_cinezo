create table theatres(id uuid primary key default gen_random_uuid(), name text not null);
create table stores(
 id uuid primary key default gen_random_uuid(), theatre_id uuid not null references theatres,
 name text not null, account_ref text not null, verified boolean not null default false,
 accepting boolean not null default false, delivery text not null default 'staff' check(delivery in ('staff','assigned','claim')),
 pickup boolean not null default false, seat_delivery boolean not null default true, check(pickup or seat_delivery),
 fee_bps integer not null check(fee_bps between 0 and 10000), agreement text not null, unique(id,theatre_id)
);
create table seats(id uuid primary key default gen_random_uuid(),theatre_id uuid not null references theatres,label text not null,
 tag_hash text unique not null, closes timestamptz not null, unique(id,theatre_id));
create table items(id uuid primary key default gen_random_uuid(),store_id uuid not null references stores,name text not null,
 price integer not null check(price>0),stock integer not null check(stock>=0), available boolean not null default true,unique(id,store_id));
create table staff(id uuid primary key default gen_random_uuid(),email text unique not null, password_hash text not null);
create table memberships(staff_id uuid references staff,store_id uuid references stores,role text check(role in ('owner','kitchen','runner')),primary key(staff_id,store_id));
create table sessions(hash text primary key,staff_id uuid references staff,expires timestamptz not null);
create table orders(
 id uuid primary key default gen_random_uuid(), code text unique not null, theatre_id uuid not null,
 store_id uuid not null,seat_id uuid not null, method text not null check(method in ('seat','pickup')),delivery text not null,
 key_hash text unique not null, request_hash text not null,tracking_hash text not null, collection_hash text,
 total integer not null check(total>0),fee integer not null check(fee between 0 and total),agreement text not null,
 account_ref text not null,state text not null check(state in ('PENDING_PAYMENT','RECEIVED','PREPARING','READY','OUT_FOR_DELIVERY','DELIVERED','COLLECTED','EXPIRED','CANCELLED')),
 expires timestamptz not null,assigned_to uuid references staff,version integer not null default 0,created timestamptz default now(),
 foreign key(store_id,theatre_id) references stores(id,theatre_id),foreign key(seat_id,theatre_id) references seats(id,theatre_id),unique(id,store_id)
);
create table order_lines(order_id uuid,store_id uuid,item_id uuid,name text not null,price integer not null,qty integer not null check(qty>0),
 primary key(order_id,item_id),foreign key(order_id,store_id) references orders(id,store_id),foreign key(item_id,store_id) references items(id,store_id));
create table payments(provider_ref text primary key,order_id uuid references orders, amount integer not null check(amount>0),currency text not null check(currency='INR'),main boolean not null);
create unique index single_primary_capture on payments(order_id) where main;
create table journal(id bigint generated always as identity primary key,source text not null,order_id uuid not null references orders,
 debit text not null,credit text not null, amount integer not null check(amount>0), check(debit<>credit),unique(source,debit,credit));
create table movements(id uuid primary key default gen_random_uuid(),order_id uuid not null references orders,payment_ref text not null references payments,
 kind text not null check(kind in ('transfer','refund','recovery')),amount integer not null check(amount>0),
 status text not null default 'due' check(status in ('due','processing','confirmed','settled','held')),
 request_key text unique not null,provider_ref text unique, bank_ref text,reason text not null, created timestamptz not null default now());
create table events(id bigint generated always as identity primary key,order_id uuid references orders,actor text not null,action text not null,created timestamptz not null default now());
create index board on orders(store_id,state,created); create index due on movements(status,created);
