-- P-43 安全回退：先关闭真实模式并回退应用，再执行本脚本。
-- 新表和新列保留，避免丢失访客恢复信息、文件版本和费用证据；确认备份后才可另行清理。
-- 旧应用不理解全周期预算，回退后只能运行公开演示，不能重新开启旧真实模式。

update public.invites set disabled = true where revoked_at is not null;

drop function if exists public.finish_shared_report(date, text, text, text);
drop function if exists public.claim_shared_report(date, timestamptz);
drop function if exists public.usage_status(date, uuid, bigint, bigint, bigint, bigint, bigint, bigint, bigint);
drop function if exists public.release_usage(uuid, text, jsonb);
drop function if exists public.settle_usage(uuid, jsonb);
drop function if exists public.settle_expired_usage();
drop function if exists public.reserve_usage(date, text, uuid, text, text, text, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, timestamptz);
drop function if exists public.save_visitor_files(uuid, jsonb);
drop function if exists public.create_invite_batch(integer, text, integer, integer, timestamptz);
drop function if exists public.revoke_invite(text);
drop function if exists public.rotate_recovery(uuid, text);
drop function if exists public.recover_visitor(text, text);
drop function if exists public.join_invite(text, text, text, text);

alter table public.invites alter column max_visitors set default 20;
