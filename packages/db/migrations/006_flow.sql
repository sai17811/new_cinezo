alter table orders add column accepted_deadline timestamptz;
alter table orders add column issue_flag boolean not null default false;
create index open_acceptance on orders(accepted_deadline) where state='RECEIVED';
create table provider_disputes(id text primary key,order_id uuid references orders,amount integer not null check(amount>0),state text not null,updated timestamptz default now());
create table data_requests(id uuid primary key default gen_random_uuid(),order_id uuid references orders,kind text check(kind in ('export','erase')),state text not null default 'requested',created timestamptz default now());
