-- Orders: guest and staff orders, their items, per-day token numbers, packaged-goods stock.

-- Token numbers restart each local day. The upsert below is atomic, so two simultaneous orders never share a token.
create table day_counter (
  day date primary key,
  last_token integer not null default 0
);

create table orders (
  id uuid primary key default gen_random_uuid(),
  order_day date not null,
  token integer not null check (token > 0),
  place_id text not null references place (id),
  assigned_place text references place (id),            -- bay orders can be assigned to a table when the guest walks in
  kind text not null check (kind in ('table', 'bay', 'group', 'counter')),
  mode text not null check (mode in ('dine', 'take')),
  status text not null default 'new' check (status in ('new', 'cooking', 'ready', 'served', 'paid', 'cancelled')),
  idem_key text not null,                                -- client-made key: a retried request returns the same order
  request_hash text not null,                            -- same key with a different cart is refused, not silently merged
  note text not null default '' check (length(note) <= 200),
  car text not null default '' check (length(car) <= 40),
  budget_min smallint not null default 0 check (budget_min between 0 and 240),
  phone text not null default '' check (phone = '' or phone ~ '^[6-9][0-9]{9}$'),
  total_paise integer not null check (total_paise >= 0),
  work_k numeric(7, 2) not null default 0 check (work_k >= 0),   -- station minutes needed on the main kitchen line
  work_b numeric(7, 2) not null default 0 check (work_b >= 0),   -- ... on the bar and dessert line
  span_min numeric(5, 1) not null default 0 check (span_min >= 0),
  source text not null default 'guest' check (source in ('guest', 'staff')),
  created_by uuid references staff_user (id),
  created_at timestamptz not null default now(),
  ack_at timestamptz,
  cook_at timestamptz,
  ready_at timestamptz,
  served_at timestamptz,
  unique (order_day, token),
  unique (idem_key)
);
create index orders_open_idx on orders (created_at) where status in ('new', 'cooking');
create index orders_place_idx on orders (place_id, created_at desc);
create index orders_assigned_idx on orders (assigned_place) where assigned_place is not null;
create index orders_day_idx on orders (order_day, status);

create table order_item (
  id bigint generated always as identity primary key,
  order_id uuid not null references orders (id) on delete cascade,
  item_id text not null,                                 -- a menu id, or the id of a built dish such as thali_rice_sambar-rasam_none_none
  name text not null,
  detail text not null default '',                       -- what a built dish contains
  cat text not null,
  qty smallint not null check (qty between 1 and 99),
  unit_price_paise integer not null check (unit_price_paise >= 0),   -- the price at the time of ordering
  is_pack boolean not null default false
);
create index order_item_order_idx on order_item (order_id);

-- An order only moves forward. Anything else is a bug, so the database refuses it.
create function orders_status_forward() returns trigger language plpgsql as $$
begin
  if new.status = old.status then return new; end if;
  if not (
    (old.status = 'new' and new.status in ('cooking', 'cancelled')) or
    (old.status = 'cooking' and new.status in ('ready', 'cancelled')) or
    (old.status = 'ready' and new.status in ('served', 'paid', 'cancelled')) or
    (old.status = 'served' and new.status in ('paid', 'cancelled'))
  ) then
    raise exception 'illegal order status change % -> %', old.status, new.status;
  end if;
  return new;
end $$;
create trigger orders_status_forward_trg before update of status on orders
  for each row execute function orders_status_forward();

-- Packaged goods from the processing unit. Stock only goes down through orders, and never below zero.
create table pack_stock (
  item_id text primary key references menu_item (id),
  stock integer not null check (stock >= 0),
  batch text,
  made_on date,
  shelf_days integer check (shelf_days is null or shelf_days > 0),
  updated_at timestamptz not null default now()
);
