create table reset_tokens(hash text primary key,staff_id uuid not null references staff,expires timestamptz not null,issued_by uuid not null references staff);
alter table sessions add column public_id uuid not null unique default gen_random_uuid();
alter table sessions add column created timestamptz not null default now();
create table privacy_actions(id bigint generated always as identity primary key,request_id uuid references data_requests,actor uuid references staff,action text not null,created timestamptz default now());
create table menu_versions(id bigint generated always as identity primary key,item_id uuid references items,details jsonb not null,created timestamptz default now());
