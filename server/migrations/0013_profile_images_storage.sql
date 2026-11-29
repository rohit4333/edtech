-- Private Supabase Storage bucket for uploaded class-identity pictures.
--
-- Object naming contract: <user-id>/<profile-image-id>/<filename>. Only the
-- signed-in owner can read their own object. Founder and relationship-manager
-- review reads are service-role-only through the Express API; browsers never
-- receive a Supabase object URL. No anon policy or Data API table grant is
-- created, and role checks read app_metadata rather than editable metadata.

insert into storage.buckets (id, name, public)
values ('profile-images', 'profile-images', false)
on conflict (id) do update set public = false;

drop policy if exists p_profile_images_owner_read on storage.objects;

create policy p_profile_images_owner_read
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'profile-images'
    and split_part(objects.name, '/', 1) = auth.uid()::text
  );
