-- Indexes for joins and dashboard reports that previously scanned whole tables.
create index if not exists order_lines_order on order_lines(order_id);
create index if not exists movements_order on movements(order_id, kind);
create index if not exists delivery_issues_order on delivery_issues(order_id, status);
create index if not exists orders_created on orders(created);
create index if not exists items_store on items(store_id, name);
