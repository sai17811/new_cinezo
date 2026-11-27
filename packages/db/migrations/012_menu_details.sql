-- Menu card details shown on the customer menu (cinezo.in layout).
alter table items add column description text not null default '' check (length(description) <= 160);
alter table items add column popular boolean not null default false;
alter table items add column veg boolean not null default true;
