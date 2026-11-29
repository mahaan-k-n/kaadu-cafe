-- Foundation: venue, settings, places, menu, staff, sessions, audit log.
-- Money is stored as integer paise so totals and GST never drift.

create table venue (
  id smallint primary key check (id = 1),          -- one café for now; venue_id columns can be added when a second outlet is real
  name text not null,
  timezone text not null default 'Asia/Kolkata',
  created_at timestamptz not null default now()
);
insert into venue (id, name) values (1, 'Kaadu Café');

create table setting (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

-- A place is somewhere a guest or order can be: a table, a parking bay, the counter, or a bus group.
create table place (
  id text primary key,
  kind text not null check (kind in ('table', 'bay', 'counter', 'group')),
  label text not null,
  seats smallint check (seats is null or seats > 0),
  active boolean not null default true,
  sort smallint not null default 0
);

create table menu_category (
  id text primary key,
  name text not null,
  sort smallint not null
);

create table menu_item (
  id text primary key,
  category_id text not null references menu_category (id),
  name text not null check (length(name) between 1 and 120),
  name_kn text,
  description text not null default '',
  price_paise integer not null check (price_paise >= 0),
  was_price_paise integer check (was_price_paise is null or was_price_paise >= 0),   -- combos: sum of parts, for "you save"
  veg boolean not null default true,
  prep_min numeric(5, 1) not null check (prep_min >= 0),   -- minutes of one station's time
  eat_min numeric(5, 1) not null check (eat_min >= 0),     -- minutes to eat
  is_pack boolean not null default false,                  -- packaged in the processing unit, no cooking
  spice smallint not null default 0 check (spice between 0 and 3),
  allergens text[] not null default '{}',
  includes text[] not null default '{}',                   -- combo parts (menu_item ids)
  popular boolean not null default false,
  chef_pick boolean not null default false,
  sold_out boolean not null default false,
  back_at text,                                            -- shown to guests, e.g. "5 PM"
  active boolean not null default true,
  updated_at timestamptz not null default now()
);
create index menu_item_category_idx on menu_item (category_id);

-- Group sets cooked in batches for buses.
create table group_set (
  id text primary key,
  name text not null,
  description text not null default '',
  price_paise integer not null check (price_paise >= 0),
  prep_min numeric(5, 1) not null check (prep_min >= 0),
  eat_min numeric(5, 1) not null check (eat_min >= 0)
);

-- Build-your-own definitions (thali, dosa, coffee, sandwich). Configuration, validated by the server on every order.
create table builder_def (
  key text primary key,
  def jsonb not null,
  updated_at timestamptz not null default now()
);

create table staff_user (
  id uuid primary key default gen_random_uuid(),
  handle text not null unique check (handle = lower(handle) and handle ~ '^[a-z0-9._-]{2,24}$'),
  name text not null check (length(name) between 1 and 80),
  role text not null check (role in ('waiter', 'kitchen', 'billing', 'owner')),
  pin_hash text not null,
  active boolean not null default true,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  last_login_at timestamptz,
  created_at timestamptz not null default now()
);

create table session (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references staff_user (id),
  token_hash bytea not null unique,                        -- sha-256 of the cookie value; the raw token is never stored
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,                         -- absolute limit
  revoked_at timestamptz,
  ip text,
  user_agent text
);
create index session_user_idx on session (user_id);

-- Append-only record of what staff did. Updates and deletes are blocked by a trigger.
create table audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_id uuid references staff_user (id),
  actor_role text,
  action text not null,
  entity text,
  entity_id text,
  detail jsonb not null default '{}',
  ip text
);
create index audit_log_at_idx on audit_log (at desc);
create function audit_log_immutable() returns trigger language plpgsql as $$
begin raise exception 'audit_log is append-only'; end $$;
create trigger audit_log_no_change before update or delete on audit_log
  for each row execute function audit_log_immutable();
