-- 樂團曲風快取表：爬蟲查過的樂團結果會存在這裡，之後不用重查。
-- 只有爬蟲（用 service_role 金鑰）能讀寫；網站訪客與一般登入者完全碰不到。
-- 可以重複執行，不會壞掉。
create table if not exists public.mp_band_genre (
  name_norm  text primary key,
  name       text not null,
  is_metal   boolean,            -- true=金屬、false=不是、null=查不到
  genres     text[] not null default '{}',
  source     text,
  checked_at timestamptz not null default now()
);

alter table public.mp_band_genre enable row level security;
-- 不建立任何 policy ＝ anon / authenticated 一律讀不到也寫不了
revoke all on public.mp_band_genre from anon, authenticated;
