-- Unified infinite canvas migration (idempotent, append-only).
--
-- Companion patch to server/db/schema.sql. It only adds columns and one index;
-- no existing table, constraint, policy or grant is dropped or rewritten. The
-- student-safety model from 0001_baseline.sql stays intact: planner narration,
-- whiteboard JSON and attempt-to-concept links are service-role data only, and
-- no answer-key column is granted to an anon or authenticated browser role.

alter table public.planner_items add column if not exists concept_name text;
alter table public.planner_items add column if not exists trainer_narration text;
alter table public.planner_items add column if not exists suggested_action text;
alter table public.planner_items add column if not exists is_completed boolean default false;
alter table public.sessions add column if not exists whiteboard_pages jsonb default '[]'::jsonb;
alter table public.quiz_attempts add column if not exists concept_id uuid;

-- The column may predate this upgrade, so attach the FK by name only when it is
-- missing (same pattern as quizzes_current_question_fk in schema.sql).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'quiz_attempts_concept_id_fk'
      and conrelid = 'public.quiz_attempts'::regclass
  ) then
    alter table public.quiz_attempts
      add constraint quiz_attempts_concept_id_fk
      foreign key (concept_id) references public.planner_items(id) on delete set null;
  end if;
end $$;

create index if not exists quiz_attempts_concept_id_idx
  on public.quiz_attempts (concept_id);

-- ---------------------------------------------------------------------------
-- Privileges. Restates the pattern from schema.sql so running this migration on
-- an existing project cannot widen Data API access to the new columns. RLS is
-- already enabled on every application table by 0001_baseline.sql; the Express
-- service_role remains the only writer of canvas state.
-- ---------------------------------------------------------------------------

grant usage on schema public to authenticated, service_role;
grant all on all tables in schema public to service_role;

-- Signed-in clients reach only the sketch-sync table and the safe student
-- views. Planner narration and whiteboard pages stay behind the service role.
revoke all on all tables in schema public from anon, authenticated;
grant select, insert on public.quiz_canvas_strokes to authenticated;
grant select on public.student_quiz_questions, public.student_quiz_attempts,
  public.session_participant_names to authenticated;

-- Table-wide SELECT would override these column grants, so the answer-key
-- relations are exposed at the column level only. Note that quiz_attempts.correct
-- and concept_id are deliberately absent from the browser grant.
revoke all on public.quiz_questions from public, anon, authenticated;
revoke all on public.quiz_attempts from public, anon, authenticated;
grant select (id, quiz_id, prompt, options, position, status, source,
               template_id) on public.quiz_questions to authenticated;
grant select (id, question_id, student_id, option_index, created_at)
  on public.quiz_attempts to authenticated;

revoke all on public.planner_items, public.sessions from anon, authenticated;
revoke all on public.trainer_notes, public.quiz_templates, public.quiz_drafts,
  public.payouts, public.trainer_incidents, public.attendance_bonus_months,
  public.mvt_rankings, public.whatsapp_messages, public.support_escalations,
  public.trainer_support_logs, public.student_doubt_logs from anon, authenticated;
revoke all on public.student_quiz_questions, public.student_quiz_attempts,
  public.session_participant_names from anon;
