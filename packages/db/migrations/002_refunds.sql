alter table movements add column store_share integer check(store_share>=0);
alter table movements add column fee_share integer check(fee_share>=0);
create table refund_requests(
 id uuid primary key default gen_random_uuid(),order_id uuid references orders,
 request_key text not null,amount integer not null check(amount>0),
 reason text not null,actor uuid not null references staff, unique(order_id,request_key));
create table delivery_issues(
 id uuid primary key default gen_random_uuid(),order_id uuid not null references orders,actor text not null,
 reason text not null,status text not null default 'open' check(status in ('open','resolved')),resolution text,created timestamptz default now());
