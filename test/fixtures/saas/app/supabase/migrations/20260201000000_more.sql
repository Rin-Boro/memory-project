alter table public.invoices add column if not exists sent_to text, add column notes text;
alter table public.invoices drop column notes;
alter table public.clients rename column phone to mobile;
alter type public.invoice_status add value if not exists 'paid';
create table public.tmp (id int);
drop table if exists public.tmp;
