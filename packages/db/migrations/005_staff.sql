alter table staff add column totp_secret text;
alter table staff add column last_totp_step bigint;
create table auth_attempts(key text primary key,started timestamptz not null,hits integer not null);
create table show_rules(store_id uuid primary key references stores,accept_seconds integer not null default 600 check(accept_seconds>=60));
