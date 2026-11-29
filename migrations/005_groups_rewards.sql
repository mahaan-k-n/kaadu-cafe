-- Groups and buses, the driver ledger, reward stamps, reviews and the receipt log.

create table driver (
  vehicle_key text primary key,                 -- registration with spaces and punctuation removed, upper case
  vehicle text not null,
  name text not null default 'Driver',
  operator text not null default '',
  visits integer not null default 0 check (visits >= 0),
  brought integer not null default 0 check (brought >= 0),     -- guests brought in total
  free_meals integer not null default 0 check (free_meals >= 0),
  last_at timestamptz
);

-- Extra details of a group order (a bus pulling in).
create table order_group (
  order_id uuid primary key references orders (id) on delete cascade,
  name text not null check (length(name) between 1 and 40),
  vehicle text not null default '' check (length(vehicle) <= 14),
  driver text not null default '' check (length(driver) <= 30),
  headcount smallint not null check (headcount between 5 and 60),
  driver_meals smallint not null check (driver_meals between 0 and 2)
);

-- A bus announced before it arrives, so the kitchen can start cooking ahead.
create table bus (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 40),
  vehicle text not null default '' check (length(vehicle) <= 14),
  driver text not null default '' check (length(driver) <= 30),
  headcount smallint not null check (headcount between 5 and 60),
  set_id text references group_set (id),
  eta_at timestamptz not null,
  status text not null default 'expected' check (status in ('expected', 'arrived', 'gone')),
  order_id uuid references orders (id),
  created_at timestamptz not null default now(),
  arrived_at timestamptz,
  sent_at timestamptz,
  created_by uuid references staff_user (id)
);
create index bus_live_idx on bus (eta_at) where status <> 'gone';

-- Stamp card by mobile number: every 5th paid visit earns a free coffee (the rule is a placeholder, set in code).
create table customer (
  phone text primary key check (phone ~ '^[6-9][0-9]{9}$'),
  visits integer not null default 0 check (visits >= 0),
  redeemed integer not null default 0 check (redeemed >= 0),
  first_at timestamptz not null default now(),
  last_at timestamptz
);
alter table orders add column reward_counted boolean not null default false;
alter table orders add column reward_visits integer;
alter table orders add column reward_earned boolean;

create table review (
  id bigint generated always as identity primary key,
  order_id uuid not null unique references orders (id),
  token integer not null,
  place_id text not null,
  stars smallint not null check (stars between 1 and 5),
  body text not null default '' check (length(body) <= 400),
  created_at timestamptz not null default now()
);

-- Requests to send a receipt. Nothing is sent yet: a WhatsApp or email provider is connected at deploy time.
create table receipt_log (
  id bigint generated always as identity primary key,
  order_id uuid not null references orders (id),
  channel text not null check (channel in ('whatsapp', 'email')),
  to_addr text not null check (length(to_addr) between 5 and 120),
  status text not null default 'logged' check (status in ('logged', 'sent', 'failed')),
  created_at timestamptz not null default now(),
  unique (order_id, channel, to_addr)
);

-- Menu edits by staff are logged as audit entries; supply batches note when they were made.
alter table pack_stock add column if not exists restocked_at timestamptz;
