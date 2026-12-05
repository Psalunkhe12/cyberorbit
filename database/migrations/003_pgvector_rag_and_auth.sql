-- CyberOrbit SOC Database Migration
-- Migration: 003_pgvector_rag_and_auth.sql
-- Description:
--   1. Enables PostgreSQL pgvector extension for semantic security knowledge retrieval (RAG).
--   2. Creates public.security_knowledge_embeddings for resolved incidents, analyst notes, and MITRE TTPs.
--   3. Provides match_security_knowledge() cosine-similarity RPC with strict RBAC RLS.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS public.security_knowledge_embeddings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_type TEXT NOT NULL CHECK (source_type IN ('incident', 'alert_note', 'mitre_ttp')),
    source_id TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    embedding vector(768) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (source_type, source_id)
);

CREATE INDEX IF NOT EXISTS idx_security_knowledge_source
    ON public.security_knowledge_embeddings(source_type, source_id);

CREATE INDEX IF NOT EXISTS idx_security_knowledge_embedding_cosine
    ON public.security_knowledge_embeddings
    USING ivfflat (embedding vector_cosine_ops)
    WITH (lists = 50);

ALTER TABLE public.security_knowledge_embeddings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE tablename = 'security_knowledge_embeddings'
          AND policyname = 'Select security knowledge embeddings'
    ) THEN
        CREATE POLICY "Select security knowledge embeddings"
            ON public.security_knowledge_embeddings
            FOR SELECT USING (true);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE tablename = 'security_knowledge_embeddings'
          AND policyname = 'RBAC Manage security knowledge embeddings'
    ) THEN
        CREATE POLICY "RBAC Manage security knowledge embeddings"
            ON public.security_knowledge_embeddings
            FOR ALL
            USING (public.get_user_role() IN ('ADMIN', 'SOC_LEAD', 'ANALYST'))
            WITH CHECK (public.get_user_role() IN ('ADMIN', 'SOC_LEAD', 'ANALYST'));
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.match_security_knowledge(
    query_embedding vector(768),
    match_threshold FLOAT DEFAULT 0.65,
    match_count INT DEFAULT 3
)
RETURNS TABLE (
    id UUID,
    source_type TEXT,
    source_id TEXT,
    title TEXT,
    content TEXT,
    metadata JSONB,
    similarity FLOAT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        ske.id,
        ske.source_type,
        ske.source_id,
        ske.title,
        ske.content,
        ske.metadata,
        1 - (ske.embedding <=> query_embedding) AS similarity
    FROM public.security_knowledge_embeddings AS ske
    WHERE 1 - (ske.embedding <=> query_embedding) >= match_threshold
    ORDER BY ske.embedding <=> query_embedding
    LIMIT LEAST(GREATEST(match_count, 1), 10);
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;

REVOKE ALL ON FUNCTION public.match_security_knowledge(vector, FLOAT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_security_knowledge(vector, FLOAT, INT) TO authenticated, service_role;
