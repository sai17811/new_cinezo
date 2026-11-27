-- One-time invite links for everyone who works in a theatre. Cinezo invites a theatre's admin;
-- the theatre admin invites store managers, kitchen staff and runners. The person opens the
-- link, sets a password and, for admins and managers, enrols an authenticator app.
create table staff_invites(
 id uuid primary key default gen_random_uuid(),
 token_hash text not null unique,          -- sha256 of the token; the token itself is shown once
 email text not null check(email=lower(email) and length(email)<=200),
 theatre_id uuid not null references theatres,
 store_id uuid references stores,
 role text not null check(role in ('theatre_admin','theatre_runner','manager','kitchen','store_runner')),
 mfa_secret text,                          -- authenticator seed (encrypted) for admin and manager invites
 issued_by uuid references staff,
 created timestamptz not null default now(),
 expires timestamptz not null,
 accepted_at timestamptz,
 accepted_by uuid references staff,
 revoked_at timestamptz,
 check((role in ('theatre_admin','theatre_runner'))=(store_id is null)),
 foreign key(store_id,theatre_id) references stores(id,theatre_id)
);
create index staff_invites_theatre on staff_invites(theatre_id, created desc);
-- One live invite per person and role at a time; a new one replaces it.
create unique index staff_invites_live on staff_invites(email, theatre_id, coalesce(store_id, theatre_id), role)
 where accepted_at is null and revoked_at is null;
