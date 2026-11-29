-- Quiz attempts link back to the planner concept that produced the question.
--
-- Live databases created from the reviewed migrations predated this column,
-- while server/db/schema.sql and the answer/reveal routes already write it.
-- The column, foreign key and index are added idempotently so older databases
-- converge without touching rows or granting the Data API any new access.

alter table public.quiz_attempts add column if not exists concept_id uuid;

-- The constraint may predate this upgrade, so attach it by name only when it is
-- missing. No anon/authenticated grant is created; the Express service role
-- remains the only writer of quiz attempt answers and links.
do $quiz_attempt_concept$ begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'quiz_attempts_concept_id_fk'
      and conrelid = 'public.quiz_attempts'::regclass
  ) then
    alter table public.quiz_attempts
      add constraint quiz_attempts_concept_id_fk
      foreign key (concept_id) references public.planner_items(id) on delete set null;
  end if;
end $quiz_attempt_concept$;

create index if not exists quiz_attempts_concept_id_idx
  on public.quiz_attempts (concept_id);
