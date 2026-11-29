-- Billing: invoices, GST split, payments. Bills are never edited or deleted; a mistake is corrected by a new document, not by changing an old one.

create table invoice_counter (id smallint primary key check (id = 1), last_no integer not null default 0);
insert into invoice_counter (id) values (1);

create table bill (
  no text primary key,                                   -- KC-0001, gapless: allocated inside the same transaction that writes the bill
  idem_key text not null unique,
  issued_at timestamptz not null default now(),
  place_id text not null references place (id),
  sub_paise integer not null check (sub_paise >= 0),
  discount_paise integer not null default 0 check (discount_paise >= 0),
  discount_type text check (discount_type in ('pct', 'amt')),
  discount_value numeric(8, 2),
  discount_reason text,
  base_paise integer not null check (base_paise >= 0),   -- taxable value
  gst_paise integer not null check (gst_paise >= 0),
  cgst_paise integer not null check (cgst_paise >= 0),
  sgst_paise integer not null check (sgst_paise >= 0),
  round_off_paise integer not null default 0,
  total_paise integer not null check (total_paise >= 0 and total_paise % 100 = 0),   -- always a whole rupee
  gst_rate numeric(5, 2) not null,
  gst_mode text not null check (gst_mode in ('incl', 'excl')),
  cafe text not null,
  gstin text not null default '',
  phone text not null default '' check (phone = '' or phone ~ '^[6-9][0-9]{9}$'),
  kinds text[] not null default '{}',
  tokens integer[] not null default '{}',
  created_by uuid references staff_user (id),
  check (discount_paise <= sub_paise)
);
create index bill_issued_idx on bill (issued_at);

create table bill_item (
  id bigint generated always as identity primary key,
  bill_no text not null references bill (no),
  item_id text not null,
  name text not null,
  qty integer not null check (qty > 0),
  unit_price_paise integer not null check (unit_price_paise >= 0)
);
create index bill_item_bill_idx on bill_item (bill_no);

create table payment (
  id bigint generated always as identity primary key,
  bill_no text not null references bill (no),
  mode text not null check (mode in ('cash', 'upi', 'card')),
  amount_paise integer not null check (amount_paise > 0),
  tendered_paise integer check (tendered_paise is null or tendered_paise >= amount_paise),   -- cash handed over, so change can be shown
  ref text not null default '',
  created_at timestamptz not null default now()
);
create index payment_bill_idx on payment (bill_no);

create function money_record_immutable() returns trigger language plpgsql as $$
begin raise exception '% records cannot be changed or deleted', tg_table_name; end $$;
create trigger bill_immutable before update or delete on bill for each row execute function money_record_immutable();
create trigger bill_item_immutable before update or delete on bill_item for each row execute function money_record_immutable();
create trigger payment_immutable before update or delete on payment for each row execute function money_record_immutable();

alter table orders add column bill_no text references bill (no);
alter table orders add column paid_at timestamptz;
create index orders_bill_idx on orders (bill_no) where bill_no is not null;

-- A paid order always carries its bill and time.
alter table orders add constraint orders_paid_has_bill check (status <> 'paid' or (bill_no is not null and paid_at is not null));

-- Orders move forward. One deliberate exception: a mis-tap can be stepped back one stage, only inside a transaction that says so,
-- and never once the order is billed.
create or replace function orders_status_forward() returns trigger language plpgsql as $$
begin
  if new.status = old.status then return new; end if;
  if (
    (old.status = 'new' and new.status in ('cooking', 'cancelled')) or
    (old.status = 'cooking' and new.status in ('ready', 'cancelled')) or
    (old.status = 'ready' and new.status in ('served', 'paid', 'cancelled')) or
    (old.status = 'served' and new.status in ('paid', 'cancelled'))
  ) then return new; end if;
  if current_setting('kaadu.allow_back', true) = 'on' and old.bill_no is null and (
    (old.status = 'cooking' and new.status = 'new') or
    (old.status = 'ready' and new.status = 'cooking') or
    (old.status = 'served' and new.status = 'ready')
  ) then return new; end if;
  raise exception 'illegal order status change % -> %', old.status, new.status;
end $$;
