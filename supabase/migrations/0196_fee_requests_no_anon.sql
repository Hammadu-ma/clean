/* fee approval RPCs are for signed-in staff only (already applied live) */
revoke execute on function public.list_fee_requests(text), public.review_fee_request(uuid,text,text) from public, anon;
