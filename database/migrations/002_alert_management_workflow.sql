-- CyberOrbit SOC Database Migration
-- Migration: 002_alert_management_workflow.sql
-- Description:
--   1. Extends public.alerts with detection rule metadata, 5-tuple evidence, analyst attribution,
--      incident linkage, updated_at, and optimistic concurrency version counter.
--   2. Creates public.alert_status_history and public.alert_notes tables for auditable triage.
--   3. Fixes permissive write RLS policies on public.alerts so VIEWER and anon cannot mutate alerts.
--   4. Enforces valid alert status transitions, RBAC, and optimistic concurrency via trigger & RPCs.

-- ==========================================
-- 1. EXTEND PUBLIC.ALERTS SCHEMA
-- ==========================================
ALTER TABLE public.alerts
    ADD COLUMN IF NOT EXISTS source_port INTEGER,
    ADD COLUMN IF NOT EXISTS destination_port INTEGER,
    ADD COLUMN IF NOT EXISTS protocol TEXT,
    ADD COLUMN IF NOT EXISTS rule_id TEXT,
    ADD COLUMN IF NOT EXISTS rule_name TEXT,
    ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'suricata',
    ADD COLUMN IF NOT EXISTS raw_event JSONB,
    ADD COLUMN IF NOT EXISTS incident_id UUID REFERENCES public.incidents(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS assigned_to TEXT,
    ADD COLUMN IF NOT EXISTS reviewed_by TEXT,
    ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS updated_by TEXT,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_alerts_rule_id ON public.alerts(rule_id);
CREATE INDEX IF NOT EXISTS idx_alerts_incident_id ON public.alerts(incident_id);
CREATE INDEX IF NOT EXISTS idx_alerts_updated_at ON public.alerts(updated_at DESC);

-- ==========================================
-- 2. ALERT STATUS HISTORY & INVESTIGATION NOTES
-- ==========================================
CREATE TABLE IF NOT EXISTS public.alert_status_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    alert_id UUID NOT NULL REFERENCES public.alerts(id) ON DELETE CASCADE,
    previous_status TEXT NOT NULL CHECK (previous_status IN ('UNREVIEWED', 'CONFIRMED', 'MITIGATED', 'DISMISSED')),
    new_status TEXT NOT NULL CHECK (new_status IN ('UNREVIEWED', 'CONFIRMED', 'MITIGATED', 'DISMISSED')),
    changed_by TEXT NOT NULL,
    changed_by_name TEXT,
    changed_by_role TEXT,
    reason TEXT,
    version_after INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_alert_status_history_alert_id
    ON public.alert_status_history(alert_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.alert_notes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    alert_id UUID NOT NULL REFERENCES public.alerts(id) ON DELETE CASCADE,
    author_email TEXT NOT NULL,
    author_name TEXT,
    author_role TEXT,
    note TEXT NOT NULL CHECK (char_length(trim(note)) > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_alert_notes_alert_id
    ON public.alert_notes(alert_id, created_at DESC);

-- Expand audit_logs action CHECK constraint for full alert triage auditability
DO $$
DECLARE
    constraint_name TEXT;
BEGIN
    SELECT con.conname INTO constraint_name
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'audit_logs'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%ALERT_ACKNOWLEDGED%';

    IF constraint_name IS NOT NULL THEN
        EXECUTE format('ALTER TABLE public.audit_logs DROP CONSTRAINT %I', constraint_name);
    END IF;

    ALTER TABLE public.audit_logs
        ADD CONSTRAINT audit_logs_action_check CHECK (
            action IN (
                'LOGIN',
                'ALERT_ACKNOWLEDGED',
                'ALERT_STATUS_CHANGED',
                'ALERT_NOTE_ADDED',
                'INCIDENT_CREATED',
                'INCIDENT_UPDATED',
                'INCIDENT_RESOLVED',
                'RULE_CREATED',
                'RULE_UPDATED',
                'AI_ANALYSIS_GENERATED',
                'RESPONSE_REQUESTED',
                'RESPONSE_APPROVED',
                'RESPONSE_REJECTED'
            )
        );
END $$;

-- ==========================================
-- 3. STRICT RLS POLICIES FOR ALERT WORKFLOW
-- ==========================================
ALTER TABLE public.alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alert_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alert_notes ENABLE ROW LEVEL SECURITY;

-- Remove permissive write policies from 001 that bypassed RBAC
DROP POLICY IF EXISTS "Public insert access for alerts" ON public.alerts;
DROP POLICY IF EXISTS "Public update access for alerts" ON public.alerts;
DROP POLICY IF EXISTS "RBAC Alerts Modify" ON public.alerts;

-- Authenticated read access (keep existing public select if present, add history/note selects)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'alerts' AND policyname = 'Public select access for alerts') THEN
        CREATE POLICY "Public select access for alerts" ON public.alerts FOR SELECT USING (true);
    END IF;

    CREATE POLICY "RBAC Alerts Insert" ON public.alerts
        FOR INSERT WITH CHECK (public.get_user_role() IN ('ADMIN', 'SOC_LEAD', 'ANALYST'));

    CREATE POLICY "RBAC Alerts Update" ON public.alerts
        FOR UPDATE
        USING (public.get_user_role() IN ('ADMIN', 'SOC_LEAD', 'ANALYST'))
        WITH CHECK (public.get_user_role() IN ('ADMIN', 'SOC_LEAD', 'ANALYST'));

    CREATE POLICY "RBAC Alerts Delete" ON public.alerts
        FOR DELETE USING (public.get_user_role() IN ('ADMIN', 'SOC_LEAD'));

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'alert_status_history' AND policyname = 'Select alert status history') THEN
        CREATE POLICY "Select alert status history" ON public.alert_status_history FOR SELECT USING (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'alert_status_history' AND policyname = 'Insert alert status history RBAC') THEN
        CREATE POLICY "Insert alert status history RBAC" ON public.alert_status_history
            FOR INSERT WITH CHECK (public.get_user_role() IN ('ADMIN', 'SOC_LEAD', 'ANALYST'));
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'alert_notes' AND policyname = 'Select alert notes') THEN
        CREATE POLICY "Select alert notes" ON public.alert_notes FOR SELECT USING (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'alert_notes' AND policyname = 'Insert alert notes RBAC') THEN
        CREATE POLICY "Insert alert notes RBAC" ON public.alert_notes
            FOR INSERT WITH CHECK (public.get_user_role() IN ('ADMIN', 'SOC_LEAD', 'ANALYST'));
    END IF;
END $$;

-- ==========================================
-- 4. ALERT STATE MACHINE & CONCURRENCY TRIGGER
-- ==========================================
CREATE OR REPLACE FUNCTION public.is_valid_alert_transition(p_from TEXT, p_to TEXT)
RETURNS BOOLEAN AS $$
BEGIN
    IF p_from = p_to THEN
        RETURN FALSE;
    END IF;

    CASE p_from
        WHEN 'UNREVIEWED' THEN
            RETURN p_to IN ('CONFIRMED', 'MITIGATED', 'DISMISSED');
        WHEN 'CONFIRMED' THEN
            RETURN p_to IN ('MITIGATED', 'DISMISSED', 'UNREVIEWED');
        WHEN 'MITIGATED' THEN
            RETURN p_to IN ('UNREVIEWED');
        WHEN 'DISMISSED' THEN
            RETURN p_to IN ('UNREVIEWED');
        ELSE
            RETURN FALSE;
    END CASE;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE OR REPLACE FUNCTION public.enforce_alert_transition_and_version()
RETURNS TRIGGER AS $$
BEGIN
    -- Prevent silent concurrent overwrite on direct UPDATE statements
    IF NEW.version IS DISTINCT FROM OLD.version THEN
        RAISE EXCEPTION 'CONFLICT: Optimistic concurrency version mismatch on alert % (row v%, supplied v%).',
            OLD.id, OLD.version, NEW.version
            USING ERRCODE = '40001';
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status THEN
        IF NOT public.is_valid_alert_transition(OLD.status, NEW.status) THEN
            RAISE EXCEPTION 'INVALID_TRANSITION: Cannot transition alert from % to %.',
                OLD.status, NEW.status
                USING ERRCODE = '22023';
        END IF;
    END IF;

    NEW.version := COALESCE(OLD.version, 1) + 1;
    NEW.updated_at := now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_alerts_enforce_workflow ON public.alerts;
CREATE TRIGGER trg_alerts_enforce_workflow
    BEFORE UPDATE ON public.alerts
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_alert_transition_and_version();

-- ==========================================
-- 5. ATOMIC RBAC RPCs FOR ALERT STATUS & NOTES
-- ==========================================
CREATE OR REPLACE FUNCTION public.transition_alert_status(
    p_alert_id UUID,
    p_new_status TEXT,
    p_expected_version INTEGER,
    p_reason TEXT DEFAULT NULL,
    p_assigned_to TEXT DEFAULT NULL
)
RETURNS public.alerts AS $$
DECLARE
    v_role TEXT;
    v_actor_email TEXT;
    v_actor_name TEXT;
    v_alert public.alerts;
    v_updated public.alerts;
BEGIN
    v_actor_email := auth.jwt() ->> 'email';
    SELECT role, name INTO v_role, v_actor_name
    FROM public.user_profiles
    WHERE user_id = auth.uid() OR (v_actor_email IS NOT NULL AND email = v_actor_email)
    LIMIT 1;

    IF v_role IS NULL OR v_role NOT IN ('ADMIN', 'SOC_LEAD', 'ANALYST') THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Role % is not permitted to transition alert statuses.', COALESCE(v_role, 'ANONYMOUS')
            USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_alert
    FROM public.alerts
    WHERE id = p_alert_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Alert % does not exist.', p_alert_id
            USING ERRCODE = 'P0002';
    END IF;

    IF COALESCE(v_alert.version, 1) <> p_expected_version THEN
        RAISE EXCEPTION 'CONFLICT: Alert % was modified concurrently (current v%, expected v%). Reload before retrying.',
            p_alert_id, COALESCE(v_alert.version, 1), p_expected_version
            USING ERRCODE = '40001';
    END IF;

    IF NOT public.is_valid_alert_transition(v_alert.status, p_new_status) THEN
        RAISE EXCEPTION 'INVALID_TRANSITION: Transition from % to % is not permitted.',
            v_alert.status, p_new_status
            USING ERRCODE = '22023';
    END IF;

    UPDATE public.alerts
    SET
        status = p_new_status,
        reviewed_by = COALESCE(v_actor_email, v_actor_name, 'AUTHENTICATED_ANALYST'),
        reviewed_at = now(),
        updated_by = COALESCE(v_actor_email, v_actor_name, 'AUTHENTICATED_ANALYST'),
        assigned_to = COALESCE(p_assigned_to, assigned_to)
    WHERE id = p_alert_id
      AND COALESCE(version, 1) = p_expected_version
    RETURNING * INTO v_updated;

    INSERT INTO public.alert_status_history (
        alert_id,
        previous_status,
        new_status,
        changed_by,
        changed_by_name,
        changed_by_role,
        reason,
        version_after
    ) VALUES (
        p_alert_id,
        v_alert.status,
        v_updated.status,
        COALESCE(v_actor_email, 'AUTHENTICATED_ANALYST'),
        v_actor_name,
        v_role,
        NULLIF(trim(COALESCE(p_reason, '')), ''),
        v_updated.version
    );

    INSERT INTO public.audit_logs (
        "user",
        action,
        entity,
        old_value,
        new_value,
        timestamp
    ) VALUES (
        COALESCE(v_actor_email, v_actor_name, 'AUTHENTICATED_ANALYST'),
        'ALERT_STATUS_CHANGED',
        p_alert_id::TEXT,
        jsonb_build_object('status', v_alert.status, 'version', v_alert.version),
        jsonb_build_object('status', v_updated.status, 'version', v_updated.version, 'reason', p_reason),
        now()
    );

    RETURN v_updated;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.add_alert_note(
    p_alert_id UUID,
    p_note TEXT
)
RETURNS public.alert_notes AS $$
DECLARE
    v_role TEXT;
    v_actor_email TEXT;
    v_actor_name TEXT;
    v_trimmed TEXT;
    v_inserted public.alert_notes;
BEGIN
    v_trimmed := trim(COALESCE(p_note, ''));
    IF char_length(v_trimmed) = 0 THEN
        RAISE EXCEPTION 'VALIDATION_ERROR: Investigation note cannot be empty.'
            USING ERRCODE = '22023';
    END IF;

    v_actor_email := auth.jwt() ->> 'email';
    SELECT role, name INTO v_role, v_actor_name
    FROM public.user_profiles
    WHERE user_id = auth.uid() OR (v_actor_email IS NOT NULL AND email = v_actor_email)
    LIMIT 1;

    IF v_role IS NULL OR v_role NOT IN ('ADMIN', 'SOC_LEAD', 'ANALYST') THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Role % is not permitted to add investigation notes.', COALESCE(v_role, 'ANONYMOUS')
            USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.alert_notes (
        alert_id,
        author_email,
        author_name,
        author_role,
        note
    ) VALUES (
        p_alert_id,
        COALESCE(v_actor_email, 'AUTHENTICATED_ANALYST'),
        v_actor_name,
        v_role,
        v_trimmed
    )
    RETURNING * INTO v_inserted;

    INSERT INTO public.audit_logs (
        "user",
        action,
        entity,
        old_value,
        new_value,
        timestamp
    ) VALUES (
        COALESCE(v_actor_email, v_actor_name, 'AUTHENTICATED_ANALYST'),
        'ALERT_NOTE_ADDED',
        p_alert_id::TEXT,
        NULL,
        jsonb_build_object('note_id', v_inserted.id, 'note_length', char_length(v_trimmed)),
        now()
    );

    RETURN v_inserted;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE ALL ON FUNCTION public.transition_alert_status(UUID, TEXT, INTEGER, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.transition_alert_status(UUID, TEXT, INTEGER, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.add_alert_note(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.add_alert_note(UUID, TEXT) TO authenticated;

-- Enable Realtime for alert status history and notes
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.alert_status_history;
        ALTER PUBLICATION supabase_realtime ADD TABLE public.alert_notes;
    END IF;
EXCEPTION
    WHEN duplicate_object THEN NULL;
    WHEN OTHERS THEN NULL;
END $$;
