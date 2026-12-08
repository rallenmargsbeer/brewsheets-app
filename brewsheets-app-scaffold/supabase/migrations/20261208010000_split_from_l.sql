-- Litres in the tank when a beer was split off, so each split's share of the brew is known.
alter table public.batches add column if not exists split_from_l numeric;
update public.batches set split_from_l = 4600 where batch_number = '451' and split_from_l is null;
update public.batches set split_from_l = 10415 where batch_number = '453' and split_from_l is null;
