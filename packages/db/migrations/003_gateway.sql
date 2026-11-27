create table gateway_orders(order_id uuid primary key references orders,provider_order text unique,status text not null check(status in ('creating','ready','held')),checked timestamptz not null default now());
create table webhook_inbox(id text primary key,kind text not null,payment_ref text,provider_order text,received timestamptz default now(),attempts integer not null default 0,available timestamptz default now(),processed timestamptz);
create table platform_roles(staff_id uuid references staff,role text check(role in ('finance','support','admin')),primary key(staff_id,role));
create table audit_log(id bigint generated always as identity primary key,actor uuid,action text not null,entity text not null,created timestamptz default now());
