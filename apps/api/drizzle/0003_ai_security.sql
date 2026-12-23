-- Phase 02 security migration (hand-written): grants, RLS, immutability. See ADR-0011.
GRANT SELECT, INSERT, UPDATE, DELETE ON company_ai_settings, knowledge_documents, knowledge_chunks, ai_conversations, ai_messages, approvals TO amos_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON ai_usage TO amos_app;
--> statement-breakpoint
GRANT USAGE ON SEQUENCE ai_usage_id_seq, ai_messages_id_seq TO amos_app;
--> statement-breakpoint
-- Tenant-scoped tables: company context required for every operation.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['company_ai_settings', 'knowledge_documents', 'knowledge_chunks', 'approvals'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id())', t || '_tenant', t);
  END LOOP;
  -- Conversation memory: tenant AND owning user (private per user).
  FOREACH t IN ARRAY ARRAY['ai_conversations', 'ai_messages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (company_id = app_company_id() AND user_id = app_user_id()) WITH CHECK (company_id = app_company_id() AND user_id = app_user_id())', t || '_owner', t);
  END LOOP;
END
$$;
--> statement-breakpoint
ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ai_usage FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ai_usage_select ON ai_usage FOR SELECT USING (company_id = app_company_id());
--> statement-breakpoint
CREATE POLICY ai_usage_insert ON ai_usage FOR INSERT WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
-- Usage records are billing evidence: immutable for every role (deleted only by company cascade).
CREATE TRIGGER ai_usage_no_update BEFORE UPDATE ON ai_usage
FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();
--> statement-breakpoint
ALTER TABLE approvals ADD CONSTRAINT approvals_decision_chk CHECK (
  (status IN ('pending', 'expired') AND decided_by IS NULL) OR (status NOT IN ('pending', 'expired') AND decided_by IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE ai_usage ADD CONSTRAINT ai_usage_nonnegative_chk CHECK (input_tokens >= 0 AND output_tokens >= 0 AND cost_micros >= 0);
