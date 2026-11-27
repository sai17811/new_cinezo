alter table webhook_inbox add column resource jsonb;
alter table movements drop constraint movements_status_check;
alter table movements add constraint movements_status_check check(status in ('due','processing','confirmed','settled','held','cancelled'));
create table event_outbox(event_id bigint primary key references events,store_id uuid not null references stores,published timestamptz);
create function enqueue_change() returns trigger language plpgsql as $$
begin
 insert into event_outbox(event_id,store_id) select NEW.id,o.store_id from orders o where o.id=NEW.order_id;
 return NEW;
end $$;
create trigger queue_order_event after insert on events for each row execute function enqueue_change();
create table legacy_import(source_id text primary key,theatre_id uuid references theatres,store_id uuid references stores,total_paise integer,status text not null,reason text not null, imported timestamptz default now());
