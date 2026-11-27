alter table items add column category text not null default 'Snacks';
alter table items add column image_key text;
create table order_credits(id uuid primary key default gen_random_uuid(),order_id uuid references orders,amount integer not null check(amount>0),reason text not null);
create table support_actions(id uuid primary key default gen_random_uuid(),ticket_id uuid not null references delivery_issues,action text not null,actor uuid references staff,created timestamptz default now());
