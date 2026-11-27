/**
 * A person's role at one store. It comes from a store membership (store manager,
 * kitchen, store runner) or from a theatre-wide role: a theatre admin acts as
 * owner of every store in the theatre, a theatre runner delivers for every store.
 * When both exist, the strongest role wins. Parameters: $1 staff id, $2 store id.
 */
export const storeRoleQuery = `select role from (
  select role from memberships where staff_id=$1 and store_id=$2
  union all
  select role from theatre_store_roles where staff_id=$1 and store_id=$2
) r order by array_position(array['owner','kitchen','runner']::text[], role) limit 1`;

/** Every store a person can work in, with their strongest role there. Parameter: $1 staff id. */
export const staffStoresQuery = `select distinct on (r.store_id) r.store_id, s.name, r.role, t.name as theatre
  from (
    select store_id, role from memberships where staff_id=$1
    union all
    select store_id, role from theatre_store_roles where staff_id=$1
  ) r
  join stores s on s.id=r.store_id
  join theatres t on t.id=s.theatre_id
  order by r.store_id, array_position(array['owner','kitchen','runner']::text[], r.role)`;
