/* Separate "Reports" permission. The Reports page used to be gated by results.view; it now has its own
   reports.view. Everyone who could open Reports before (any role holding results.view) keeps access. */
insert into public.permissions (id, name, description, category)
values ('reports.view', 'View reports', 'Open the Reports page (academic reports and summaries).', 'Reports')
on conflict (id) do update set name = excluded.name, description = excluded.description, category = excluded.category;

insert into public.role_permissions (role_def_id, permission_id)
select rp.role_def_id, 'reports.view'
from public.role_permissions rp
where rp.permission_id = 'results.view'
on conflict do nothing;
