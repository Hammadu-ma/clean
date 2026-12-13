/* Library "pay now" orders: money the family declared must follow the order, not individual lines.
   Before: a line's amount_paid was fixed at checkout (spread over lines in random id order). If a line was
   cancelled, or got 0, the approved lines were added to Fees as fully unpaid even though the family had paid.
   Now: on approve+paid, the declared money of this order (the lines being approved + lines of the same order
   already cancelled) is pooled and spread over the approved lines, capped at what each line owes. */
create or replace function public.library_review_order_paid(p_order_id text, p_decision text, p_note text default null, p_paid boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare res jsonb; ids uuid[]; i uuid; t public.library_transactions; due numeric; pool numeric; pay numeric;
begin
  perform public._library_manage();
  ids := array(select x.id from public.library_transactions x where to_jsonb(x)->>'order_id' = p_order_id and x.status = 'requested' order by x.id);
  select coalesce(sum(coalesce(x.amount_paid, case when x.id = any(ids) then x.total + x.additional else 0 end)), 0) into pool
    from public.library_transactions x
   where to_jsonb(x)->>'order_id' = p_order_id and x.pay_mode is distinct from 'loan'
     and (x.id = any(ids) or x.status = 'cancelled');
  execute format('select public.library_review_order(p_order_id => %L, p_decision => %L, p_note => %L, p_paid => false)', p_order_id, p_decision, p_note) into res;
  if p_decision = 'approve' and coalesce(p_paid, false) then
    foreach i in array ids loop
      select * into t from public.library_transactions where id = i;
      if t.fee_item_id is null or t.status <> 'purchased' then continue; end if;
      due := t.total + t.additional;
      pay := least(pool, due);
      pool := pool - pay;
      update public.library_transactions set amount_paid = pay where id = i;
      perform public._library_pay(t.fee_item_id, pay, 'bank', to_jsonb(t)->>'bank_name', to_jsonb(t)->>'reference');
    end loop;
  end if;
  return res;
end $$;
