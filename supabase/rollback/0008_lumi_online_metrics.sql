-- 回到 0007:去掉 0008 新加的视图和函数。应用不用先退:记不上数字时页面照常,点「不对」会说没发出去。
-- 两张表保留:里面的数字和用户发来的话仍然跟着访客一起删、一起到期清掉。
-- 确认不再要了,先导出,再单独执行:
--   drop table public.reply_feedback; drop table public.visitor_days;
drop view if exists public.online_metrics;
drop function if exists public.save_visitor_days(uuid, jsonb);
drop function if exists public.note_visitor_day(uuid, date, integer);
