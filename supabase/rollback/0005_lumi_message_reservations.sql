-- 先关闭真实模式并回退应用；保留句数预留历史，不删除用户数据。
revoke all on function public.reserve_message(uuid,text,timestamptz),public.commit_message(uuid,text),public.release_message(uuid,text)
 from public,anon,authenticated,service_role;
drop function if exists public.reserve_message(uuid,text,timestamptz);
drop function if exists public.commit_message(uuid,text);
drop function if exists public.release_message(uuid,text);
