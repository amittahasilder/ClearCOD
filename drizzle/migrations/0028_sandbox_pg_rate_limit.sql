-- Step Sandbox: Isolated PostgreSQL-backed atomic distributed rate limiter
-- Used EXCLUSIVELY in multi-factor verified online sandbox mode (RATE_LIMIT_BACKEND=postgres-sandbox)
-- Real production continues to require Upstash Redis and forbids memory fallback.

CREATE TABLE IF NOT EXISTS auth.sandbox_rate_limits (
  key_hash TEXT PRIMARY KEY,
  window_start_ms BIGINT NOT NULL,
  hit_count INTEGER NOT NULL CHECK (hit_count >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS sandbox_rate_limits_updated_at_idx
  ON auth.sandbox_rate_limits (updated_at);
--> statement-breakpoint

REVOKE ALL ON TABLE auth.sandbox_rate_limits FROM PUBLIC;
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clearcod_app') THEN
    REVOKE ALL ON TABLE auth.sandbox_rate_limits FROM clearcod_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clearcod_auth') THEN
    REVOKE ALL ON TABLE auth.sandbox_rate_limits FROM clearcod_auth;
  END IF;
END $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION auth.consume_sandbox_rate_limit(
  p_key_hash TEXT,
  p_window_ms BIGINT,
  p_limit INTEGER
)
RETURNS TABLE (
  allowed BOOLEAN,
  remaining INTEGER,
  reset_at_ms BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, auth
AS $$
DECLARE
  v_now_ms BIGINT := (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT;
  v_hit_count INTEGER;
  v_window_start_ms BIGINT;
BEGIN
  IF p_key_hash IS NULL OR length(trim(p_key_hash)) < 16 OR length(p_key_hash) > 128 THEN
    RAISE EXCEPTION 'INVALID_RATE_LIMIT_KEY';
  END IF;
  IF p_window_ms IS NULL OR p_window_ms < 1000 OR p_window_ms > 86400000 THEN
    RAISE EXCEPTION 'INVALID_RATE_LIMIT_WINDOW';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
    RAISE EXCEPTION 'INVALID_RATE_LIMIT_CAP';
  END IF;

  INSERT INTO auth.sandbox_rate_limits (key_hash, window_start_ms, hit_count, updated_at)
  VALUES (p_key_hash, v_now_ms, 1, NOW())
  ON CONFLICT (key_hash) DO UPDATE
  SET
    window_start_ms = CASE
      WHEN (v_now_ms - auth.sandbox_rate_limits.window_start_ms) >= p_window_ms THEN v_now_ms
      ELSE auth.sandbox_rate_limits.window_start_ms
    END,
    hit_count = CASE
      WHEN (v_now_ms - auth.sandbox_rate_limits.window_start_ms) >= p_window_ms THEN 1
      ELSE auth.sandbox_rate_limits.hit_count + 1
    END,
    updated_at = NOW()
  RETURNING
    auth.sandbox_rate_limits.hit_count,
    auth.sandbox_rate_limits.window_start_ms
  INTO v_hit_count, v_window_start_ms;

  allowed := (v_hit_count <= p_limit);
  remaining := GREATEST(0, p_limit - v_hit_count);
  reset_at_ms := v_window_start_ms + p_window_ms;
  RETURN NEXT;
END;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION auth.consume_sandbox_rate_limit(TEXT, BIGINT, INTEGER) FROM PUBLIC;
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clearcod_app') THEN
    REVOKE ALL ON FUNCTION auth.consume_sandbox_rate_limit(TEXT, BIGINT, INTEGER) FROM clearcod_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clearcod_auth') THEN
    GRANT EXECUTE ON FUNCTION auth.consume_sandbox_rate_limit(TEXT, BIGINT, INTEGER) TO clearcod_auth;
  END IF;
END $$;
