# Learning Engine Audit Report
**Project**: Mathify 1:1 Maths Tutor  
**Scope**: Read-only audit of Learning Engine architecture  
**Date**: 2026-12-05  

---
## 1. Topic-wise Quiz-gated Learning Engine

### Current Implementation

**Quiz Lifecycle & Flow** (server/routes/trainer.js lines 726-976):
- **Launch**: `POST /sessions/:sessionId/quiz/launch` — reads guide state for `currentConceptId`, sets `quiz.status='live'`, `phase='answering'`, populates first question, clears attempts/reveals/selections
- **Answer**: `POST /sessions/:sessionId/quiz/answers` (student) — validates question is current, answer not already submitted, phase is `answering`/`recheck`, records attempt with `correct: optionIndex === question.answerIndex`, pushes attempt, publishes `quiz.answer.saved` and `quiz.option.selected` events, auto-completes planner item if correct
- **Next**: `POST /sessions/:sessionId/quiz/next` — checks pending section/mastery gates via `masteryGating.pendingParallelCheck()` or `temporaryPlannerFixture.pendingSection()`, advances to next question, phases `complete` when no next question
- **Reveal**: `POST /sessions/:sessionId/quiz/reveal` (trainer) — marks questions revealed, publishes `quiz.answer.revealed`, fires `quiz_perfect_score` celebration if all correct
- **Hints**: `POST /sessions/:sessionId/quiz/hints` (trainer) — grants hints to students, publishes `quiz.assistance.granted` (no hint text on shared channel)
- **Reteach**: `POST /sessions/:sessionId/quiz/reteach` — sets phase to `reteach`
- **New check**: `POST /sessions/:sessionId/quiz/new-check` — generates AI parallel question for reteach

**Answer Evaluation** (server/routes/student.js lines 101-245):
- Student submits option index, server computes `correct: optionIndex === question.answerIndex`
- Attempt stored with `id`, `questionId`, `optionIndex`, `correct`, `at`, optional `conceptId`
- If correct and conceptId present, planner item marked `is_completed: true` via `db.updatePlannerItem()`
- Realtime publishes `planner.updated` with `conceptId` and `isCompleted: true` — **correctness never broadcast on shared channel**
- Student response: `{ attemptId, saved: true, savedAnswer: { questionId, optionIndex, at }, phase: 'awaiting_reveal' }`

**Quiz State Machine** (classroom/session.js lines 682-700):
- Phases: `answering`, `awaiting_reveal`, `revealed`, `reteach`, `recheck`, `complete`
- Status: `live`, `ended`
- Server-owned `quizState` tracks: `index`, `seen`, `correct`, `answered`, `chosen`, `phase`, `revealed`, `recheckCount`, `seconds`, `attemptId`, `revealRecorded`, `parallelSolved`, `pollTimer`, `serverLive`

**Answer Validation** (classroom/session.js lines 1081-1128):
- `mapQuizQuestion()` strips answer keys, hints, explanations from student view
- Only trainer receives `answer` and `why` fields

### What Works Well
- Clean separation of trainer-only vs student-visible quiz data via serializers
- Attempt persistence with concept attribution
- Realtime events keep both sides in sync without exposing keys
- Planner auto-completion on correct answer closes the loop between quiz and guide

### What's Missing or Broken
- **No explicit passing threshold logic** in the quiz flow — correctness is per-answer, but no concept-level "3/3 correct = section complete" enforcement except through planner fixture or mastery gating
- **Quiz phase `recheck` handling** is present but the trigger for entering recheck (vs just next question) is controlled by `requiresCorrectAnswer` on questions and `masteryGating.pendingParallelCheck()`
- **No answer reveal to student** — correctness is withheld until trainer reveals, but the student-side `quiz.answers/:attemptId` endpoint only reveals `revealed: true/false`, not the correct answer key
- **Section-level gating** is fixture-dependent (temporaryPlannerFixture) rather than universal; ordinary quizzes rely on `requiresCorrectAnswer` per-question

### Required Frontend/Backend/Database Changes
- **Database**: Quiz attempts already stored in `quiz_attempts` table (normalized) with `correct`, `concept_id`, `question_id`, `option_index`, `created_at`. No schema changes needed.
- **Backend**: Add passing threshold evaluation — after N correct answers in a section, auto-advance or mark section complete. Currently only planner fixture does this.
- **Frontend**: Student needs to know when a section is complete (visual indicator on `quizSectionProgress`/`quizSectionLock`). Currently the client infers from `guideState.progress.sectionComplete`.

### Realtime Event Requirements
- `quiz.launched` — trainer launches quiz
- `quiz.answer.saved` — student answer recorded (no correctness)
- `quiz.answer.revealed` — trainer reveals answers (with questionIds)
- `quiz.option.selected` — student option choice
- `planner.updated` — concept completion from quiz correctness
- `quiz.question.changed` — next question transition
- `quiz.completed` — quiz end

### Authorization Requirements
- Trainer-only: launch, reveal, hints, new-check, reteach
- Student-only: answers, selections
- Both: `auth.loadSession` middleware validates session access via `canAccessSession()`
- Student answers never include `correct` or `answerIndex` on wire

### Tests Required
- Quiz launch → answer → reveal → next question flow (end-to-end)
- Attempt persistence and idempotency (no double-submission)
- Planner item auto-completion on correct answer
- Section gating with/without temporary planner fixture
- Realtime event ordering and deduplication
- Student isolation: student cannot see another student's attempts or correctness

### Conflicts with Production-Hardening Work
- **JSONB divergence**: Quiz attempt schema uses normalized columns (`correct`, `concept_id`, `question_id`, `option_index`, `created_at`) — consistent across mock/live
- **LiveKit egress**: Quiz mode does not affect media tracks; `quizLive()` is separate from `isTrainer` media checks
- **Token renewal**: Session quiz state is read-only from browser perspective; token refresh does not affect quiz state
- **No conflicts detected** — quiz gating is well-encapsulated

---
## 2. Session-wise Trainer Checklist

### Current Implementation

**Checklist Loading** (server/db/supabase.js `listPlannerItems` lines 1301-1317):
- Reads planner items from `planner_items` table (normalized) or falls back to `session.planner` (service record)
- Items have: `id`, `label`, `position`, `done` (or `isCompleted`/`is_completed`)
- Serialized via `sessionPlannerRow()` and `fromPlannerRow()` for consistent client shape

**Progress Persisted** (server/db/supabase.js `updatePlannerItem` lines 1319-1360):
- PATCH `/planner_items?id=eq.{id}` with `plannerPatch()` — supports `label`, `position`, `concept_name`, `trainer_narration`, `suggested_action`, `is_completed`
- Also updates mirrored `session.planner` array for consistency
- Cascades to `session.guideState` via `getGuideState()` / `setGuideState()`

**Undo** — Not explicitly implemented. Changes are PATCH mutations to planner_items. No soft-delete or versioning. Would require client-side state management or server-side audit trail.

**Realtime Updates** (server/routes/trainer.js):
- `planner.updated` event published on: step change (`/guide/step`), completion (`/guide/complete`), manual patch (`/planner`)
- Payload: `plannerUpdatedPayload(conceptId, state)` containing `id`, `currentConceptId`, `currentStep`
- Realtime via `realtime.publish(session.id, 'planner.updated', payload)`

**Checklist State Shape** (classroom/session.js `guideState`):
- `progress`: `{ currentConceptId, currentQuestionId, completedQuestionIds, unlockRule, minimumCorrectPerSection, sectionCorrect, sectionRequired, sectionComplete, unlockedNext, complete }`
- `sectionComplete` = `correct >= required` (default required=3)

### What Works Well
- Planner items persist across session reloads (normalized `planner_items` table + mirror in session record)
- Realtime `planner.updated` keeps all clients in sync
- Guide state derives from planner + attempts, enabling section-level progress
- `setGuideState()` / `getGuideState()` provide single source of truth for current concept

### What's Missing or Broken
- **No undo/redo** — planner edits are permanent PATCHes. No server-side undo stack.
- **No batch operations** — trainer must update items one-by-one or replace entire session.planner array
- **Checklist "progress" is partial** — `sectionComplete` is computed from `sectionCorrect >= sectionRequired`, but there's no persistent "checklist state" per concept; it's derived from attempts
- **No checklist-specific API** — all planner operations go through generic `planner_items` CRUD; no "toggle checklist item" endpoint
- **Temporary fixture only** — `temporaryPlannerFixture` provides section-gated progression (3 correct = unlock next) but is dev-only, not wired into live Supabase flow

### Required Frontend/Backend/Database Changes
- **Database**: No new tables needed. Add `checklist_version` or `checklist_undo` column to `planner_items` if undo required.
- **Backend**: Add `POST /sessions/:sessionId/checklist/undo` or similar, or extend `updatePlannerItem` to support soft-delete with `done: false` restoration.
- **Frontend**: Add visual checklist component that tracks per-concept progress independent of the guide index bar. Currently the guide is the only checklist.

### Realtime Event Requirements
- `planner.updated` — any planner change (step, completion, label, position)
- Should also include `checklistProgress` if we add checklist-specific state

### Authorization Requirements
- Trainer/founder only: all planner edits
- Student cannot modify planner items
- `auth.loadSession` + `requireTrainerAccess` middleware enforce this

### Tests Required
- Planner item CRUD round-trip (create, update, read)
- Realtime planner updates across multiple clients
- Guide state derivation from planner + attempts
- Undo/redo scenarios (if implemented)
- Concurrent planner edits conflict resolution

### Conflicts with Production-Hardening Work
- **LiveKit egress**: No impact — planner is screen-state, not media
- **Token renewal**: Session record reloaded on each API call; quiz state is separate
- **JSONB divergence**: Planner uses normalized `planner_items` + JSON mirror in `sessions.planner` — both paths maintained
- **No conflicts**

---
## 3. Teaching Modes (Guide Mode | Self-Teaching Mode)

### Current Implementation

**Mode Toggling** (classroom/session.js lines 300-307):
- `guideToggle` click handler: `guideBody.hidden = !open` — toggles visibility of trainer guide panel
- No explicit "mode" flag in server state; it's purely a UI visibility toggle
- `studentView = params.get('view') === 'student' || user.role === 'student'` determines role

**Guide Mode** (trainer-visible):
- Legacy guide: `session.plannerGuide` with story, concepts, practice questions, progress tracking
- Smart guide: `window.MathifySmartGuide` separate reading surface with index bar, narrative, practice
- Both can coexist; smart guide owns index bar when present (`renderGuideConcepts` line 869)
- Trainer sees full guide with notes, narration, future beats

**Self-Teaching Mode** (student-visible):
- Student sees only current concept/beat (guide.js lines 957-971)
- No index bar, no answer keys, no hints, no explanations, no trainer notes
- `studentStory` shows narrative line only
- `liveChapterDeck`/`liveTopicDeck` show current concept title
- Whiteboard hints fade via `boardHint.is-gone` class (classroom-file-analysis.md line 239)

**Mode Effects**:
- **Quiz/Guide**: `guideState.progress` computed differently for trainer vs student (serializers.js `toStudentSession` strips trainer-only fields)
- **Whiteboard**: Hints fade as student engages (classroom-file-analysis.md line 217-239)
- **Engagement**: Reactions and celebrations work in both modes

### What Works Well
- Clear role-based serialization (student never sees trainer notes, answer keys, hints)
- Guide toggling is simple UI action with server-side state persistence
- Student view is aggressively scrubbed of all trainer-only material
- Modes coexist without conflicts

### What's Missing or Broken
- **No explicit "teaching mode" or "self-teaching mode" flag** in server/database — it's inferred from `user.role` and `studentView` URL param
- **No persistent mode state** — mode is per-session per-visit, not stored
- **No frontend API** to programmatically switch modes; only via DOM toggle
- **No "self-teaching mode" checklist system** beyond the fading whiteboard hints
- **Mode not captured in session state** — if a student returns to a session, mode defaults to trainer view unless `?view=student` is passed

### Required Frontend/Backend/Database Changes
- **Database**: Add `teaching_mode` column to `sessions` or `users` table, or use a separate `session_modes` table. Could be ENUM: `'guide'`, `'self-teaching'`, `'auto'`
- **Backend**: Add `PUT /sessions/:sessionId/teaching-mode` endpoint to persist mode choice
- **Frontend**: Add mode selector UI (radio buttons or toggle) that persists choice and sends to server
- **Serializer**: Ensure `toStudentSession` and `toTrainerSession` respect the mode flag

### Realtime Event Requirements
- `mode_switched` — when trainer or student changes mode, broadcast so other participants see the UI update
- Could piggyback on existing `planner.updated` or add new event

### Authorization Requirements
- Trainer can switch mode for their session
- Student can switch their own view via `?view=student` or UI toggle
- Founder can override any mode

### Tests Required
- Mode switch persistence across session reloads
- Student view never leaks trainer material
- Trainer view always has access to guide/planner
- Mode cookie/localStorage survives navigation
- Cross-role realtime consistency

### Conflicts with Production-Hardening Work
- **LiveKit egress**: No impact — mode is UI/state, not media
- **Token renewal**: Mode is per-session, not tied to auth token
- **JSONB divergence**: Mode flag would be new column, no divergence risk
- **No conflicts**

---
## 4. Configurable Passing Threshold

### Current Implementation

**Threshold Values** (server/config/policy.json lines 37-53):
```json
"quiz": {
  "unlockThreshold": 80,       // Mastery score threshold for level-up
  "scoringBands": { ... },     // easy/medium/hard bands
  "difficultyMapping": { ... } // level1/2/3 score bands
}
```

**Mastery Gating** (server/services/masteryGating.js):
- `configuredUnlockThreshold()` returns 80 by default from policy
- `configuredLevel2Threshold()` returns 50 by default
- `checkMasteryGating()`: Level 1 unlocks at >= 80, Level 2 at >= configuredLevel2Threshold (50)
- `applyMasteryGating()` sets `session.masteryGating`, `session.reteachRequired`, `session.currentTopicId`

**Quiz-Level Thresholds** (mentioned in request: "2/3 correct"):
- **Not explicitly codified** as a configurable passing threshold in policy.json
- Section completion uses `temporaryPlannerFixture` with `minimumCorrectPerSection: 3` (hardcoded in fixture validator lines 114-115)
- `sectionStats()` in temporaryPlannerFixture.js lines 250-275: `required = minimumCorrectPerSection || 3`, `complete = correct >= required`
- Mastery gating uses score thresholds (80/50), not per-question correct counts

**Per-Question Correctness** (server/routes/student.js line 183):
- `correct: optionIndex === question.answerIndex` — binary per-answer, no aggregate threshold

**Attempt Evaluation** (server/db/supabase.js `scoreFromAttempts` lines 262-267):
```js
function scoreFromAttempts(session) {
  const attempts = (session && session.quiz && session.quiz.attempts) || [];
  if (!attempts.length) return 0;
  const correct = attempts.filter(function (attempt) { return attempt.correct; }).length;
  return Math.round((correct / attempts.length) * 100);
}
```
- Returns percentage score from attempts, but this is used for mastery display, not for passing/failing threshold

### What Works Well
- Mastery score thresholds (80% for level-up) are configured in policy.json
- Score calculation from attempts is consistent
- Level-2 threshold configurable separate from level-1

### What's Missing or Broken
- **No configurable "passing threshold" of 2/3 or 3/3 correct answers** for quiz sections
- Section completion in temporary fixture hardcodes `3` as minimum (line 115)
- No way for trainer to configure "3 correct answers unlock next section" vs "2/3"
- Mastery threshold (80%) is separate from quiz-passing threshold
- The "2/3 correct" mentioned in the request query is not found in the codebase

### Required Frontend/Backend/Database Changes
- **policy.json**: Add `passingThreshold` field, e.g.:
  ```json
  "passingThreshold": { "minCorrect": 3, "minScorePct": 80 }
  ```
- **masteryGating.js**: Reference policy thresholds instead of hardcoded values
- **trainer routes**: Add endpoint to set session-level passing threshold, or use global policy
- **student routes**: Surface threshold information to trainer dashboard

### Realtime Event Requirements
- No realtime events needed for threshold config — it's static policy
- May need `policy_updated` if dynamic reconfiguration is desired

### Authorization Requirements
- Founder/trainer configure policy thresholds
- No per-session override needed (or optionally per-session if we add it)

### Tests Required
- Policy threshold changes reflected in mastery gating
- Score calculation consistency
- Level-up/level-down boundary conditions
- Edge cases: 0%, 100%, boundary values

### Conflicts with Production-Hardening Work
- **JSONB divergence**: Policy is read from static JSON file, no database divergence
- **LiveKit egress**: No impact
- **Token renewal**: No impact
- **No conflicts**

---
## 5. Attempts and Student Isolation

### Current Implementation

**Attempt Persistence** (server/db/supabase.js `findAttemptRowRaw` / `updateQuizAttempt` lines 1409-1494):
- Stored in `quiz_attempts` table (normalized DB) with columns: `id`, `question_id`, `student_id`, `option_index`, `correct`, `concept_id`, `created_at`
- Also mirrored in `session.quiz.attempts` array for fast access
- `findAttemptRowRaw()` tries normalized DB first, then falls back to session.planner/quiz.attempts

**Student Isolation** (server/middleware/auth.js `canAccessSession` lines 186-195):
- Trainer: `session.trainerId === user.id`
- Student: `session.studentId === user.id`
- Parent: `user.childId === session.studentId`
- Founder: unrestricted

**Attempt Uniqueness** (server/routes/student.js line 149-156):
- Before recording answer, checks `session.quiz.attempts.some(item => item.questionId === question.id)`
- Returns `409 ALREADY_ANSWERED` if student already answered that question
- Attempt ID is generated client-side: `'attempt_' + Date.now() + '_' + question.id`

**Attempt Retrieval** (server/routes/student.js line 249-275):
- `GET /sessions/:sessionId/quiz/attempts/:attemptId` — returns attempt `correct` only after question is revealed
- Before reveal: returns `{ revealed: false }`
- After reveal: returns `{ revealed: true, correct: attempt.correct === true }`

**Isolation Enforcement** (server/serializers.js):
- `STUDENT_FORBIDDEN_KEYS` includes `correct`, `answerIndex`, `answer_key`, `explanation`, etc.
- `stripTrainerOnlyFields()` strips these from all student payloads
- `toStudentSession()` calls `stripTrainerOnlyFields(..., 'student')`
- Student `toStudentQuiz()` only shows `correct` after reveal (line 321): `if (revealed[attempt.questionId]) result.correct = attempt.correct`

### What Works Well
- Strong student isolation — answers never leak across students
- Attempt deduplication per-question-per-student
- Correctness hidden until trainer reveals
- Attempt IDs are opaque and unique

### What's Missing or Broken
- **No retry/attempt limit** logic — student can retry indefinitely (or until session ends)
- **No attempt versioning** — if student changes answer, new attempt is pushed (no upsert)
- **No cross-student analytics** — attempts are isolated by `student_id` in DB, but no aggregate reporting across students
- **No partial credit** — binary `correct: true/false` only
- **No attempt expiration** — attempts persist beyond session

### Required Frontend/Backend/Database Changes
- **Database**: No new columns needed. Attempts already have `student_id` FK.
- **Backend**: Add attempt limits per session if required, or retry policy
- **Frontend**: Surface attempt count / retry info to trainer
- **Serializer**: Already correct — student never sees `correct` before reveal

### Realtime Event Requirements
- `quiz.answer.saved` — already fired on each answer
- Could add `attempt.updated` for attempt count tracking
- No new events strictly required

### Authorization Requirements
- Student can only submit answers for their own `session.studentId`
- Trainer can view all attempts for their session
- Founder can view all attempts
- `auth.loadSession` + `canAccessSession()` enforce this

### Tests Required
- Student A cannot see Student B's attempts
- Attempt deduplication prevents double-submission
- Correctness hidden until reveal, then correctly exposed
- Attempt retrieval endpoint behaves correctly at different reveal states
- Isolation boundary enforcement

### Conflicts with Production-Hardening Work
- **JSONB divergence**: Attempts use normalized columns (`correct`, `concept_id`, `question_id`, `option_index`, `created_at`, `student_id`) — consistent
- **LiveKit egress**: No impact — attempts are data, not media
- **Token renewal**: Attempts tied to session, not auth token
- **No conflicts**

---
## 6. Mastery-based Progression

### Current Implementation

**Progression Rules** (server/services/masteryGating.js lines 68-101):
- `checkMasteryGating(studentId, topicId, currentQuizScore, thresholdOverride, currentLevel)`:
  - Level 1: unlock next if `currentScore >= 80` (configuredUnlockThreshold)
  - Level 2: unlock next if `currentScore >= LEVEL_2_UNLOCK_THRESHOLD` (configuredLevel2Threshold, default 50)
  - Level 3: no published rule → stays in trainer-led reteach
  - Returns: `{ unlockedNext, reteachRequired, nextTopicId, status }`

**Progression States** (from request: Locked, In Progress, Quiz Pending, Failed, Passed, Completed):
- **`unlocked_next`**: Student moved to next topic automatically
- **`reteach_required`**: Student stays on current topic, trainer should add new check
- **`level_1_basics_mastered`**: Level 1 basics mastered
- **`level_2_moderate_mastery`**: Level 2 moderate mastery
- **Status strings**: `'unlocked_next'` or `'reteach_required'`

**Topic Completion → Next Topic Unlock** (server/routes/trainer.js `quiz/next` lines 905-976):
- `masteryGating.pendingParallelCheck(session)` checks if all `requiresCorrectAnswer` questions in the quiz have been solved correctly
- `temporaryPlannerFixture.pendingSection(session)` checks fixture-based section completion (3 correct)
- If pending, returns 409 with message about required correct answers
- If `body.force`, allows override with forced entry in `session.quiz.overrides`

**Previous Topic Completion Unlocks Next Topic** (how it works):
- `applyMasteryGating()` sets `session.currentTopicId` only when `unlockedNext` is true
- `session.reteachRequired` flag prevents moving forward without reteach
- `session.masteryGating` decision stored on session

**State Transitions**:
- **Locked**: Session quiz not launched, planner items not complete, mastery score below threshold
- **In Progress**: Quiz live, answers being submitted, section gating active
- **Quiz Pending**: `pendingParallelCheck` or `pendingSection` returns a pending question — student must answer correctly
- **Failed**: Mastery score below threshold, `reteachRequired: true`
- **Passed**: Mastery score above threshold, `unlockedNext: true`
- **Completed**: Session status = `'ended'` or `'completed'`, all planner items done, mastery high enough

**Whiteboard/Planner Integration** (classroom/session.js `applySectionProgress` lines 818-850):
- `guideState.sectionComplete = correct >= required`
- Toggles `quizSectionProgress`/`quizSectionLock` CSS classes
- `syncPracticeControls` disables "Next" when `sectionLocked`

### What Works Well
- Clear mastery states with `checkMasteryGating()` return object
- Level-1 and level-2 thresholds configurable via policy.json
- Level-3 has no automated rule → trainer-led, which is appropriate
- `pendingParallelCheck()` and `pendingSection()` provide client-side gating
- States map well to UI affordances (locked next button, etc.)

### What's Missing or Broken
- **No "Quiz Pending" state in mastery gating** — the "pending" state comes from quiz session checks, not mastery gating
- **No "Failed" state propagated to student UI** — student only sees `reteachRequired` on trainer side
- **Level 3 has no rule** — stays in trainer-led reteach indefinitely; no auto-unlock
- **No "Completed" state** — session status must be manually changed to `'ended'`/`'completed'`; no auto-completion when mastery + planner done
- **Progression not tied to quiz passing** — mastery score comes from attempt percentages, but quiz "passing" (3/3 correct) is separate
- **No student-facing progression display** — mastery appears on dashboard as number, but no roadmap of topics unlocked/failed

### Required Frontend/Backend/Database Changes
- **Database**: 
  - Add `session.topic_progress` or `session.completion_status` column if wanted
  - Or use existing `session.mastery` field (0-100) + `session.reteachRequired`
- **masteryGating.js**: Add level-3 rule or document that it's intentionally trainer-led
- **Add "completed" auto-state**: When `unlockedNext && !reteachRequired && all planner items done` → auto-set session status
- **Student UI**: Display progression roadmap (topics attempted, passed, failed, next)

### Realtime Event Requirements
- `mastery_gated` — when gating decision is made, broadcast so all clients update progression state
- `topic_unlocked` — when next topic becomes available
- `session_completed` — when session auto-completes

### Authorization Requirements
- Mastery gating is trainer-visible; students don't need to know the thresholds
- Policy changes require founder privileges
- Session-level progression is read-access for all participants

### Tests Required
- Mastery gating with various score combinations (0, 40, 50, 60, 80, 100)
- Level-1 vs level-2 threshold behavior
- Level-3 "no rule" boundary condition
- State transitions: locked → in progress → passed → completed
- Pending parallel check interactions with mastery gating
- Student sees appropriate progression indicators

### Conflicts with Production-Hardening Work
- **JSONB divergence**: Mastery gating uses policy.json + in-memory values, no DB JSONB
- **LiveKit egress**: No impact — progression is session state, not media
- **Token renewal**: Progression tied to session, reloaded on token refresh
- **TPFF blocks**: The `TPFF_BLOCKERS` and `TPFF_QUESTION_LEDGER` files reference question ledger; ensure any changes to quiz attempt schema are compatible
- **JSONB divergence**: Any new JSONB columns in schema.sql must be mirrored in mock/supabase paths

---
## Summary of Cross-Cutting Findings

### Areas of Consistency
1. **Normalized DB schema** (`server/db/schema.sql`) is the source of truth for all quiz/attempt/planner data
2. **Mock vs Live parity**: `server/db/mock.js` mirrors the Supabase adapter (`server/db/supabase.js`) — changes to one should be reflected in the other
3. **Role-based serialization**: Student vs trainer payloads are thoroughly separated via `STUDENT_FORBIDDEN_KEYS` and `TRAINER_ONLY_KEYS`
4. **Realtime event pipeline**: `server/realtime/index.js` abstracts mock vs supabase mode; same API surface

### Technical Debt / Risks
1. **Section gating is fixture-dependent**: `temporaryPlannerFixture` provides 3-correct=unlock but is dev-only
2. **No universal passing threshold**: "2/3 correct" from the request query is not codified anywhere
3. **Level 3 mastery has no rule**: Intentionally trainer-led, but no documentation/comment explains this decision
4. **Mode not persisted**: Teaching mode is per-visit, not stored in session or user state
5. **No undo for planner edits**: Permanent mutations with no audit trail

### Production-Hardening Conflicts
1. **LiveKit egress**: All engine changes are orthogonal to media/token infrastructure
2. **Token renewal**: Session state reloaded on each API call; no stale state risk
3. **JSONB divergence**: Normalized relations + service-only records are carefully mirrored; new columns must follow the pattern
4. **TPFF_QUESTION_LEDGER**: Any changes to quiz attempt question linkage must respect the question ledger constraints
5. **concurrency**: `compareAndSetSessions` in supabase.js shows patterns for safe concurrent updates — any new compare-and-set for quiz state should follow similar idempotent patterns

### Recommendations
1. **Add configurable passing threshold to policy.json** — `minCorrect` per section (default 3) and `minScorePct` (default 80)
2. **Persist teaching mode** in session or user record for cross-visit consistency
3. **Add "completed" auto-state** when mastery + planner done + no reteach required
4. **Document level-3 mastery gating intention** — is it truly infinite trainer review, or should there be a rule added later?
5. **Add section-level undo** or audit trail for planner edits
6. **Student-facing progression roadmap** — show topics passed/failed/next
7. **Ensure mock/live parity** for any new threshold/configuration fields added to policy.json