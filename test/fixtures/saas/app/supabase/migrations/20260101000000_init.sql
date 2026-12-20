-- the first schema
create type public.invoice_status as enum ('draft', 'sent');

create table public.clients (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  phone text
);

create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  status invoice_status not null default 'draft',
  total numeric(12,2),
  constraint total_positive check (total >= 0)
);

create or replace function public.touch() returns trigger as $$
begin
  create table nope (id int); -- inside a function body: not a table
  return new;
end;
$$ language plpgsql;
