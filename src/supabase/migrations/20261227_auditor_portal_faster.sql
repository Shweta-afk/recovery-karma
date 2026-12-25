-- The auditor portal was slow (user, 2026-12-24): the Overview read every call of the period three
-- times, about 2 s each on 85,000 calls, and some loads hit the 8 s limit and failed.
--
-- 1. call_audit_rows: SAME columns, SAME rows. Only the join order changes: call_audits now comes
--    second. Postgres reorders at most 8 joins (join_collapse_limit), so with the reviews joined last it
--    looked up the team and phone record of every call before asking which ones were reviewed.
--    "Best calls" went from 1,640 ms to 12 ms. Keep call_audits near the top.
-- 2. call_audit_summary: same figures. It adds the calls up per agent and portfolio team first, then
--    looks up the ~70 teams once each instead of once per call.
--
-- The contact rule and the choice of team must stay the same as in the view.

CREATE OR REPLACE VIEW public.call_audit_rows WITH (security_invoker = true) AS
SELECT
  ag.client_id,
  c.id AS call_id,
  c.created_at,
  c.agent_id,
  ag.name AS agent_name,
  ag.email AS agent_email,
  ag.agent_code,
  ag.agent_extension,
  c.call_type,
  c.dial_mode,
  c.outcome,
  c.outcome_reason,
  c.promise_amount,
  c.promise_date,
  c.promise_time,
  c.callback_date,
  c.callback_time,
  -- call_logs.duration_seconds has never been written; the ledger's is the call's billed length
  -- when the line connected. For an unanswered call the ledger's figure is ringing, not talk.
  COALESCE(c.duration_seconds, CASE WHEN led.status = 'completed' THEN led.duration_seconds END) AS duration_seconds,
  c.ring_seconds,
  c.wrap_seconds,
  c.raw_notes,
  c.ai_notes,
  c.recording_url,
  c.provider_call_id,
  c.dialed_phone,
  c.sentiment AS manager_sentiment,
  c.audited_at AS manager_audited_at,
  tag.name AS manager_audited_by,
  c.ai_transcript,
  c.ai_agent_tone,
  c.ai_debtor_tone,
  c.ai_sentiment,
  c.ai_sentiment_confidence,
  c.ai_sentiment_reasoning,
  c.ai_sentiment_analyzed_at,
  c.debtor_id,
  COALESCE(d.name, c.contact_name) AS customer_name,
  COALESCE(c.dialed_phone, d.phone_primary, c.contact_phone) AS customer_phone,
  d.phone_alternate,
  d.alt_phones,
  d.email AS customer_email,
  d.loan_reference,
  d.loan_amount,
  d.outstanding_balance,
  d.principal_amount,
  d.emi_amount,
  d.dpd,
  d.lender,
  d.product_type,
  d.product_code,
  d.status AS debtor_status,
  d.ai_score,
  d.extra,
  d.portfolio_id,
  pf.name AS portfolio_name,
  pf.lender_name AS portfolio_lender,
  pf.product_type AS portfolio_product,
  pf.uploaded_at AS portfolio_uploaded_at,
  tm.id AS team_id,
  tm.name AS team_name,
  tm.manager_id,
  mg.name AS manager_name,
  led.id AS ledger_id,
  led.provider AS ledger_provider,
  led.direction,
  led.status AS ledger_status,
  led.remote_phone,
  led.did_number,
  led.agent_handle,
  led.vendor_callid,
  led.started_at AS ledger_started_at,
  led.answered_at AS ledger_answered_at,
  led.ended_at AS ledger_ended_at,
  led.duration_seconds AS ledger_duration_seconds,
  led.recording_status,
  led.recording_error,
  a.id AS audit_id,
  a.auditor_id,
  aud.name AS auditor_name,
  a.scorecard_version,
  a.scores,
  a.score_earned,
  a.score_possible,
  a.raw_percent,
  a.final_percent,
  a.grade,
  a.fatal,
  a.fatal_codes,
  a.sentiment AS audit_sentiment,
  a.ai_agreement,
  a.ai_comment,
  a.exemplary,
  a.coaching_required,
  a.strengths,
  a.improvements,
  a.feedback_agent,
  a.feedback_manager,
  a.internal_note,
  a.agent_ack_at,
  a.agent_response,
  a.manager_seen_at,
  a.revision AS audit_revision,
  a.created_at AS audit_created_at,
  a.updated_at AS audit_updated_at,
  led.ended_by
FROM public.call_logs c
JOIN public.agents ag ON ag.id = c.agent_id
LEFT JOIN public.call_audits a ON a.call_log_id = c.id
LEFT JOIN public.agents aud ON aud.id = a.auditor_id
LEFT JOIN public.agents tag ON tag.id = c.audited_by
LEFT JOIN public.debtors d ON d.id = c.debtor_id
LEFT JOIN public.portfolios pf ON pf.id = d.portfolio_id
LEFT JOIN LATERAL (
  SELECT t.id, t.name, t.manager_id
  FROM public.teams t
  WHERE t.client_id = ag.client_id
    AND (
      t.manager_id = c.agent_id
      OR t.id IN (SELECT ta.team_id FROM public.team_agents ta WHERE ta.agent_id = c.agent_id)
    )
  ORDER BY (t.id = pf.team_id) DESC NULLS LAST, t.created_at, t.id
  LIMIT 1
) tm ON TRUE
LEFT JOIN public.agents mg ON mg.id = tm.manager_id
LEFT JOIN LATERAL (
  SELECT l.*
  FROM public.telephony_calls l
  WHERE c.provider_call_id IS NOT NULL
    AND l.provider_call_id = c.provider_call_id
    AND l.client_id = ag.client_id
  ORDER BY l.started_at DESC
  LIMIT 1
) led ON TRUE;

REVOKE ALL ON public.call_audit_rows FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.call_audit_rows TO service_role;

CREATE OR REPLACE FUNCTION public.call_audit_summary(p JSONB)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
SET work_mem = '32MB'
AS $$
DECLARE
  v_client UUID := (p->>'client_id')::UUID;
  v_from TIMESTAMPTZ := (p->>'from')::TIMESTAMPTZ;
  v_to TIMESTAMPTZ := (p->>'to')::TIMESTAMPTZ;
  v_result JSONB;
BEGIN
  WITH calls AS MATERIALIZED (
    SELECT
      c.id, c.agent_id, c.outcome, c.duration_seconds, c.provider_call_id,
      c.recording_url IS NOT NULL AS has_recording,
      c.ai_sentiment IS NOT NULL AS has_ai,
      pf.team_id AS portfolio_team_id
    FROM public.call_logs c
    LEFT JOIN public.debtors d ON d.id = c.debtor_id
    LEFT JOIN public.portfolios pf ON pf.id = d.portfolio_id
    WHERE c.agent_id = ANY (ARRAY(SELECT id FROM public.agents WHERE client_id = v_client))
      AND c.created_at >= v_from
      AND c.created_at < v_to
  ),
  -- Only the ledger rows these calls can point to. Of 127,355 calls checked, no form was saved more
  -- than a day after its call; 7 days leaves room.
  led AS (
    SELECT DISTINCT ON (l.provider_call_id) l.provider_call_id, l.status, l.duration_seconds
    FROM public.telephony_calls l
    WHERE l.client_id = v_client
      AND l.provider_call_id IS NOT NULL
      AND l.started_at >= v_from - INTERVAL '7 days'
      AND l.started_at < v_to + INTERVAL '1 day'
    ORDER BY l.provider_call_id, l.started_at DESC
  ),
  grouped AS MATERIALIZED (
    SELECT
      c.agent_id, c.portfolio_team_id,
      count(*) AS calls,
      count(*) FILTER (
        WHERE COALESCE(led.status = 'completed', c.outcome NOT IN ('no_answer', 'voicemail'))
      ) AS connected,
      sum(COALESCE(
        c.duration_seconds, CASE WHEN led.status = 'completed' THEN led.duration_seconds END, 0
      )) AS talk_seconds,
      count(*) FILTER (WHERE c.has_recording) AS with_recording,
      count(*) FILTER (WHERE c.has_ai) AS ai_done,
      count(*) FILTER (WHERE c.has_ai AND a.id IS NULL) AS ai_waiting,
      count(a.id) AS audited,
      sum(a.final_percent) AS score_sum,
      count(a.final_percent) AS score_count,
      count(*) FILTER (WHERE a.fatal) AS fatal,
      count(*) FILTER (WHERE a.exemplary) AS exemplary,
      count(*) FILTER (WHERE a.coaching_required) AS coaching
    FROM calls c
    LEFT JOIN led ON led.provider_call_id = c.provider_call_id
    LEFT JOIN public.call_audits a ON a.call_log_id = c.id
    GROUP BY c.agent_id, c.portfolio_team_id
  ),
  base AS MATERIALIZED (
    SELECT g.*, ag.name AS agent_name,
      tm.id AS team_id, COALESCE(tm.name, 'No team') AS team_name,
      tm.manager_id, mg.name AS manager_name
    FROM grouped g
    JOIN public.agents ag ON ag.id = g.agent_id
    LEFT JOIN LATERAL (
      SELECT t.id, t.name, t.manager_id
      FROM public.teams t
      WHERE t.client_id = v_client
        AND (
          t.manager_id = g.agent_id
          OR t.id IN (SELECT ta.team_id FROM public.team_agents ta WHERE ta.agent_id = g.agent_id)
        )
      ORDER BY (t.id = g.portfolio_team_id) DESC NULLS LAST, t.created_at, t.id
      LIMIT 1
    ) tm ON TRUE
    LEFT JOIN public.agents mg ON mg.id = tm.manager_id
  )
  SELECT jsonb_build_object(
    'totals', (
      SELECT jsonb_build_object(
        'calls', COALESCE(sum(calls), 0),
        'connected', COALESCE(sum(connected), 0),
        'talk_seconds', COALESCE(sum(talk_seconds), 0),
        'with_recording', COALESCE(sum(with_recording), 0),
        'ai_done', COALESCE(sum(ai_done), 0),
        'ai_waiting', COALESCE(sum(ai_waiting), 0),
        'audited', COALESCE(sum(audited), 0),
        'avg_score', round(sum(score_sum) / NULLIF(sum(score_count), 0), 1),
        'fatal', COALESCE(sum(fatal), 0),
        'exemplary', COALESCE(sum(exemplary), 0),
        'coaching', COALESCE(sum(coaching), 0)
      ) FROM base
    ),
    'teams', (
      SELECT COALESCE(jsonb_agg(t ORDER BY t.calls DESC), '[]'::jsonb) FROM (
        SELECT team_id, team_name, manager_id, manager_name,
          sum(calls) AS calls, sum(connected) AS connected,
          sum(talk_seconds) AS talk_seconds,
          count(DISTINCT agent_id) AS agents,
          sum(with_recording) AS with_recording,
          sum(audited) AS audited,
          round(sum(score_sum) / NULLIF(sum(score_count), 0), 1) AS avg_score,
          sum(fatal) AS fatal,
          sum(coaching) AS coaching
        FROM base GROUP BY team_id, team_name, manager_id, manager_name
      ) t
    ),
    'agents', (
      SELECT COALESCE(jsonb_agg(a ORDER BY a.avg_score DESC NULLS LAST, a.calls DESC), '[]'::jsonb) FROM (
        SELECT agent_id, agent_name, team_id, team_name,
          sum(calls) AS calls, sum(connected) AS connected,
          sum(talk_seconds) AS talk_seconds,
          sum(audited) AS audited,
          round(sum(score_sum) / NULLIF(sum(score_count), 0), 1) AS avg_score,
          sum(fatal) AS fatal,
          sum(exemplary) AS exemplary
        FROM base GROUP BY agent_id, agent_name, team_id, team_name
      ) a
    )
  ) INTO v_result;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.call_audit_summary(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.call_audit_summary(JSONB) TO service_role;
