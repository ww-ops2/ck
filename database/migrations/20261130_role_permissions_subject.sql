-- ============================================================
-- 角色权限模板按主体隔离迁移 v6.17 (2026-11-30)
-- 主体：遇见美好列车(subject='train') / 遇见美好总部(subject='hq')
-- 目标：role_permissions（角色默认权限模板）按主体隔离，
--       结构上支持两主体各存一套同名角色（如 purchase）的不同权限。
-- 执行：Supabase SQL Editor 全选运行（幂等，可重复执行）
-- 前置：须先执行 20261123_multi_subject.sql（subjects 字典表）
-- 注意：本脚本仅做结构改造，不写入/不改动任何权限数据。
--       存量记录加 subject 列后默认归 train；各主体角色权限的具体分配，
--       由管理员在账号管理界面按设计稿逐项勾选决定（本阶段不预置）。
-- ============================================================

-- ---------- 1. role_permissions 加 subject 列 ----------
ALTER TABLE public.role_permissions ADD COLUMN IF NOT EXISTS subject text NOT NULL DEFAULT 'train';
UPDATE public.role_permissions SET subject = 'train' WHERE subject IS NULL OR subject = '';

-- ---------- 2. 主键改为 (subject, role, permission) ----------
-- 旧主键 (role, permission) 无法让两主体各存一套同名角色权限，必须改复合主键。
ALTER TABLE public.role_permissions DROP CONSTRAINT IF EXISTS role_permissions_pkey;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'role_permissions_subject_role_perm_pkey'
  ) THEN
    ALTER TABLE public.role_permissions
      ADD CONSTRAINT role_permissions_subject_role_perm_pkey
      PRIMARY KEY (subject, role, permission);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_role_permissions_subject ON public.role_permissions (subject);

-- ---------- 3. 校验结果（执行后可读） ----------
-- SELECT subject, role, count(*) FROM public.role_permissions GROUP BY subject, role ORDER BY subject, role;
-- SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='role_permissions'::regclass;

-- ---------- 说明 ----------
-- 前端读取链：SupaDB.getEffectivePermissions(userId, role)
--   1) user_permissions（个人覆盖，按 subject 隔离，已有）→ 有记录则以个人为准
--   2) role_permissions（角色默认，本脚本纳入按 subject 隔离）→ 兜底
--   3) 都查不到 → auth-fix.js 的 getPermissionsForRole 硬编码兜底（两主体共用，仅数据库不可达时生效）
-- hq 主体走独立页 hq-app.html，用 HQ_ROLE_DEFAULT 硬编码兜底，不依赖本表，零影响。

-- ============================================================
-- 回滚（需要时单独复制执行）
-- ============================================================
/*
ALTER TABLE public.role_permissions DROP CONSTRAINT IF EXISTS role_permissions_subject_role_perm_pkey;
ALTER TABLE public.role_permissions ADD CONSTRAINT role_permissions_pkey PRIMARY KEY (role, permission);
DROP INDEX IF EXISTS public.idx_role_permissions_subject;
ALTER TABLE public.role_permissions DROP COLUMN IF EXISTS subject;
*/
