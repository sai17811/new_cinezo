create table legacy_tags(tag_digest text primary key,seat_id uuid not null references seats,created_by uuid references staff,active boolean not null default true);
