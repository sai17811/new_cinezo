-- Cinezo sells software to theatres on a monthly plan; it takes no commission on food orders.
-- Theatres run themselves: they add their own stores and runners without Cinezo approval.
create table plans(
 id text primary key,
 name text not null,
 monthly_paise integer not null check(monthly_paise>0),
 max_stores integer check(max_stores>0), -- null = unlimited
 position integer not null unique
);
insert into plans values
 ('starter','Starter',499900,2,1),
 ('growth','Growth',999900,5,2),
 ('enterprise','Enterprise',1999900,null,3);

alter table theatres add column city text not null default '';
alter table theatres add column created timestamptz not null default now();

create table subscriptions(
 theatre_id uuid primary key references theatres,
 plan_id text not null references plans,
 status text not null check(status in ('trial','active','past_due','cancelled')),
 period_start date not null,
 period_end date not null,
 created timestamptz not null default now(),
 check(period_end>period_start)
);

create table subscription_invoices(
 id uuid primary key default gen_random_uuid(),
 theatre_id uuid not null references theatres,
 plan_id text not null references plans,
 amount integer not null check(amount>=0),
 period_start date not null,
 period_end date not null,
 due date not null,
 status text not null check(status in ('paid','due','overdue','void')),
 paid_at timestamptz,
 unique(theatre_id,period_start),
 check(period_end>period_start),
 check((status='paid')=(paid_at is not null))
);
create index subscription_invoices_open on subscription_invoices(status,due) where status in ('due','overdue');

-- Theatre-wide people: an admin runs every store; a runner delivers for every store.
create table theatre_members(
 staff_id uuid not null references staff,
 theatre_id uuid not null references theatres,
 role text not null check(role in ('admin','runner')),
 created timestamptz not null default now(),
 primary key(staff_id,theatre_id)
);
create index theatre_members_theatre on theatre_members(theatre_id,role);

-- The same theatre roles expressed per store, in the store role vocabulary
-- (admin -> owner, runner -> runner), so store permission checks see both.
create view theatre_store_roles as
 select tm.staff_id, s.id as store_id, case tm.role when 'admin' then 'owner' else 'runner' end as role
 from theatre_members tm join stores s on s.theatre_id=tm.theatre_id;
