/* 0151_library_sale_slips.sql and 0151_purchase_book_auto_from_sales.sql both created slips for
   Library sales, so every sale would have produced two slips. The pb_* triggers (0151 auto_from_sales,
   0152 per-person-per-day grouping, 0153 grouping window) are the ones in use; this removes the
   duplicate grouped-by-transaction triggers and functions. The source/library_student_id/sale_txid/
   fee_item_ids columns and get_purchase_books(... source ...) stay (harmless). */
drop trigger if exists trg_purchase_book_from_library_sale on public.library_transactions;
drop trigger if exists trg_purchase_book_on_fee_change on public.fee_items;
drop function if exists public._purchase_book_from_library_sale();
drop function if exists public._purchase_book_on_fee_change();
drop function if exists public._purchase_book_refresh_status(uuid);
