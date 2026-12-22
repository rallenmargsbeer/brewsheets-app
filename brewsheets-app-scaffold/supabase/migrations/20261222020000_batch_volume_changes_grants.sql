-- The table was created without grants, so signed-in users got "permission denied" (RLS still applies).
grant select, insert, update, delete on public.batch_volume_changes to authenticated, service_role;
revoke all on public.batch_volume_changes from anon;
