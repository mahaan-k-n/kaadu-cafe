-- Floor: waiter calls and what each table or bay is doing apart from its orders.

create table call (
  id bigint generated always as identity primary key,
  place_id text not null references place (id),
  kind text not null check (kind in ('waiter', 'water', 'napkins', 'bill')),
  created_at timestamptz not null default now(),
  done_at timestamptz,
  done_by uuid references staff_user (id)
);
-- One open call of each kind per place: pressing the button twice does not stack requests.
create unique index call_open_uniq on call (place_id, kind) where done_at is null;
create index call_open_idx on call (created_at) where done_at is null;

create table place_state (
  place_id text primary key references place (id),
  scan_at timestamptz,          -- last time a guest scanned this place's code
  clearing_at timestamptz       -- set when a table is paid and needs clearing; cleared by staff
);
