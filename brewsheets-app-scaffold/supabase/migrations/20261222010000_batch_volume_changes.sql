-- Beer dumped from a batch, or other beer blended into it (from another batch, or from packaged
-- stock such as kegs). stage says where it happened: 'fv' (before filtering, so FV to BBT litres
-- already include it) or 'bt' (in the brite tank, after filtering). from_stage: the same for the
-- batch the beer was taken from.
create table if not exists public.batch_volume_changes (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.batches(id) on delete cascade,
  kind text not null check (kind in ('dump', 'blend_in')),
  stage text not null default 'fv' check (stage in ('fv', 'bt')),
  litres numeric not null check (litres > 0),
  change_date date not null default current_date,
  from_batch_id uuid references public.batches(id) on delete set null,
  from_stage text check (from_stage in ('fv', 'bt')),
  from_text text,
  abv_pct numeric,
  notes text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists batch_volume_changes_batch on public.batch_volume_changes(batch_id);
create index if not exists batch_volume_changes_from on public.batch_volume_changes(from_batch_id);

alter table public.batch_volume_changes enable row level security;
create policy "staff read" on public.batch_volume_changes for select to authenticated using (public.is_active_user());
create policy "staff insert" on public.batch_volume_changes for insert to authenticated with check (public.can_edit());
create policy "staff update" on public.batch_volume_changes for update to authenticated using (public.can_edit()) with check (public.can_edit());
create policy "staff delete" on public.batch_volume_changes for delete to authenticated using (public.can_edit());
