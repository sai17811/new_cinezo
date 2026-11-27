-- Point of sale: staff ring up walk-in sales at a store's counter.
-- Customers pay by UPI (a single-use QR from the theatre's own Razorpay account) or cash.
-- Cash goes into a drawer tracked by shifts: opening float, cash sales, counted cash at close.

create table pos_shifts(
 id uuid primary key default gen_random_uuid(),
 store_id uuid not null references stores,
 opened_by uuid not null references staff,
 opened_at timestamptz not null default now(),
 opening_float integer not null check(opening_float>=0),
 closed_by uuid references staff,
 closed_at timestamptz,
 counted_cash integer check(counted_cash>=0),
 note text check(length(note)<=200),
 check((closed_at is null)=(counted_cash is null) and (closed_at is null)=(closed_by is null))
);
-- One drawer per store: at most one open shift.
create unique index pos_shifts_open on pos_shifts(store_id) where closed_at is null;
create index pos_shifts_store on pos_shifts(store_id, opened_at desc);

-- Counter sales have no seat and no customer tracking link.
alter table orders drop constraint orders_method_check;
alter table orders add constraint orders_method_check check(method in ('seat','pickup','counter'));
alter table orders alter column seat_id drop not null;
alter table orders add constraint orders_seat_required check(method='counter' or seat_id is not null);
alter table orders add column sold_by uuid references staff;
alter table orders add column shift_id uuid references pos_shifts;
alter table orders add column counter_kitchen boolean not null default false; -- send a counter sale to the kitchen board
create index orders_shift on orders(shift_id) where shift_id is not null;

-- How each payment arrived. Online orders use Razorpay checkout; counter sales use a UPI QR or cash.
alter table payments add column method text not null default 'razorpay' check(method in ('razorpay','upi_qr','cash'));

-- The UPI QR shown for a counter sale (Razorpay QR code in staging, a local stand-in in the preview).
create table pos_payments(
 order_id uuid primary key references orders,
 qr_id text unique,
 image_url text,
 upi text,
 status text not null default 'waiting' check(status in ('waiting','paid','closed')),
 checked timestamptz not null default now(),
 created timestamptz not null default now()
);
