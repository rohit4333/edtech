# Unified Classroom UX Audit Report

**Project:** Mathify Classroom  
**Scope:** READ-ONLY audit across six key functional areas  
**Date:** Sat Dec 05 2026  
**Status:** Complete — source code analysis complete, report synthesized

---

## Overview

This report documents the findings from a comprehensive code review of the Unified Classroom UX across six functional areas: Whiteboard, Quiz overlay, Trainer Guide, Session Checklist, Shared student display, and Realtime sync. The audit is strictly read-only; no files were modified. All findings are derived from static code analysis of the following key files:

- `classroom/session.js` — Core session controller (whiteboard, quiz, sketch tools)
- `classroom/smartGuide.js` — Trainer/founder-only reading surface for planner steps
- `classroom/engagement.js` — Role-tagged reactions, celebrations, board themes
- `server/serializers.js` — Role-aware DTO builders and security sanitization
- `server/routes/trainer.js` — Trainer quiz/guide endpoints
- `server/routes/student.js` — Student quiz submission and state fetch endpoints
- `server/db/supabase.js` — Database adapter for sessions, planner, quiz attempts

The report addresses seven sub-criteria for each functional area:
1. Current implementation
2. What works well
3. What's missing/broken
4. Required FE/BE/DB changes
5. Realtime event requirements
6. Authorization requirements
7. Conflicts with production-hardening work

---

## 1. Whiteboard

### Current Implementation
The whiteboard is the central lesson desk supporting ink canvas, bar models, ratio tables, and annotations. Key components from `session.js`:
- `.paper` / `.sheet-page` CSS with radial grid background
- Expandable/resizable sketch zones (`[data-expand]`, `[data-zone-resize]`) with drag-to-resize handle
- Trainer-only sidebar (`#trainerPanel`) with `data-instruction` notes
- Student view strips trainer UI via `.view-student .trainer-only { display: none }` (session.css)
- Whiteboard close returns to camera page preserving session identity
- `MathifyFullBoard` API (external) handles `pushQuestion`, `queueQuestionText`, `syncSharing`
- Board theme selector randomized at startup and applied via `[data-board-theme]`

### What Works Well
- Sketch zone resizing with pointer drag, keyboard arrows (shift/ctrl modifiers), and aria-valuenow tracking
- Trainer notes panel toggle with aria-pressed state preservation
- Student view properly hides `.trainer-only` elements and collapses quiz stage to single column
- Board theme randomization and application works across all themes (green, white, black, grey, pink, light-blue)
- `hideTrainerUi()` removes `data-instruction` attributes and `.trainer-only` elements from DOM entirely

### What's Missing/Broken
- No client-side whiteboard persistence across sessions — strokes are session-ephemeral
- No server-owned whiteboard state sync realtime event defined in `handleSessionEvent` beyond `board.shared`
- No undo/redo stack or stroke grouping beyond individual point collection
- `board.pushQuestion` and `board.queueQuestionText` assumed to exist on `window.MathifyFullBoard` with no local fallback
- No visual distinction between trainer-drawn and student-drawn strokes

### Required FE/BE/DB Changes
- **FE:** Add `MathifyFullBoard` local mock or stub for development; implement stroke grouping/undo; add visual differentiator for stroke ownership
- **BE:** Add `/api/whiteboard/strokes` endpoint for realtime sync; add `/api/whiteboard/pages` for page tracking
- **DB:** Store whiteboard stroke metadata (userId, timestamp, stroke data) linked to session ID

### Realtime Event Requirements
- `board.shared` — Already handled in `handleSessionEvent` (session.css line 2575-2580), toggles share chip
- Missing: `whiteboard.strokes` — would broadcast new strokes to all peers
- Missing: `whiteboard.page_changed` — would notify peers of page navigation

### Authorization Requirements
- Student view always hides trainer-only content via CSS `.view-student` class
- `hideTrainerUi()` DOM removal is the primary client-side guard
- Server-side `stripTrainerOnlyFields` in `serializers.js` ensures answer keys never reach student payload
- No client-side check prevents a student from manually removing `view-student` class — relies on server DTO separation

### Conflicts with Production-Hardening Work
- `hideTrainerUi()` removes DOM elements entirely, which could conflict with SSR/ISR hydration if same HTML is shared across roles
- Board theme classes (`data-board-theme`) are persistent CSS classes; production hardening may add CSP restrictions on dynamic attribute injection
- `resize` dispatch on every zone toggle could cause layout thrashing in performance-sensitive builds

---

## 2. Quiz Overlay

### Current Implementation
The quiz overlay is a full-screen stage that replaces the whiteboard during assessment. Key components from `session.js`:
- `quizState` object tracking index, phase, timer, attempts, chosen option
- Phases: `answering`, `awaiting_reveal`, `recheck`, `reteach`, `complete`
- Quiz launch: trainer presses "Launch quiz" → `document.body.classList.add('quiz-live')` hides whiteboard/IDE/English workspace
- Student sees `Join quiz`; trainer sees `Launch quiz`
- Question flow: stem + image only on board; options remain in quiz layer
- Answer submission: `submitQuizAnswer()` POSTs to `/student/sessions/{id}/quiz/answers`
- Reveal: `revealQuizAnswer()` → `paintReveal()` shows answer key, locks options, renders feedback
- `syncPracticeControls()` gates Next/Skip/Retest/NewCheck based on phase and requirements
- `applyQuizAdvance` / `advanceQuiz` handles next-question server sync
- `quizSketchPermission` gating: student can sketch only when `studentCanSketch === true` and quiz is live + answerable
- `publishQuizEvent` / `handleSessionEvent` for local BroadcastChannel fallback
- `startQuestionSync` polls every 2s for server-owned state updates

### What Works Well
- Role-gated UI: trainer sees answer keys/correct flags; student never does (enforced by `isTrainer` checks)
- Phase-based disabling: Next, Skip, Retest, NewCheck all correctly disabled based on `quizState.phase`, `quizState.answered`, `quizState.parallelSolved`
- `syncTrainerReadiness()` pulls attempt counts from server after reveal, never before
- `refreshRevealResult()` restores student choice after reload/late event without exposing correctness
- `mapQuizQuestion()` strips `answerIndex`, `explanation`, `why` for student views; only adds them when `isTrainer`
- `lockOptions(true)` reveals correct/wrong after reveal but before key exposure
- BroadcastChannel local fallback works when realtime bridge is unavailable

### What's Missing/Broken
- No server-authoritative quiz launch gate enforcement on student client beyond `quizState.serverLive` flag
- `syncStudentQuestion` polls every 2s — no backoff on failure, no concurrent request limit
- `applyRevealEvent` only fires when `event.payload.questionIds.indexOf(current.id) !== -1` — missed if reveal covers different question
- `refreshParallelResult` requires `quizState.attemptId` — if poll missed the attempt creation window, student is stuck
- `addRecheckQuestion` falls back to local bank when server unavailable; local bank questions have `requiresCorrectAnswer: true` but no server validation
- `startQuizClock` starts at 120s but has no server-owned timeout synchronization; drift possible
- Quiz exit (`exitQuiz`) does not explicitly clear `quizState.pollTimer` in all paths before removing `quiz-live` class
- `renderQuizMirror` always renders options including answer indices for trainer; student mirror gets server-sanitized data only

### Required FE/BE/DB Changes
- **FE:** Add request timeout/abort to 2s poll; add exponential backoff; implement `quizState` reset on `quiz.ended` event from server more robustly
- **BE:** Add `/api/student/sessions/{id}/quiz/attempts` with cursor/pagination; add `/api/quiz/{id}/reveal` with guaranteed `attemptId` return; add server-owned quiz timer with drift correction
- **DB:** Store quiz attempt timestamps and correctness; store phase transition audit log; store `quiz.currentQuestionId` with version counter for optimistic sync

### Realtime Event Requirements
- `quiz.launched` — Already handled (session.js line 2511-2539), sets `quizState.serverLive = true`, calls `launchQuiz({ remote: true })`
- `quiz.answer.revealed` — Already handled (session.js line 2522-2524), calls `applyRevealEvent` then `refreshGuide`
- `quiz.completed` / `quiz.ended` — Already handled (session.js line 2525-2531), sets `quizState.serverLive = false`, calls `completeQuiz()`
- `quiz.question.changed` — Already handled (session.js line 2535-2537), calls `startQuestionSync()`
- `quiz.check.added` — Already handled, same as question.changed
- `quiz.option.selected` — Already handled (session.js line 2542-2562), mirrors choice to trainer
- `quiz.answer.saved` — Already handled (session.js line 2542-2562), same as option.selected
- `quiz.sketch.changed` — Already handled (session.js line 2563-2574), `applyQuizSketchEvent`
- `sketch.permission.changed` — Already handled (session.js line 2565-2574), `applyQuizSketchPermission`
- **Missing:** `quiz.timer.sync` — would synchronize client timeout with server-owned timeout
- **Missing:** `quiz.attempt.created` — would deliver new attemptId after student submit

### Authorization Requirements
- `isTrainer` gates all answer-key-exposing code paths (`paintReveal`, `setTrainerActions`, `setQuizPhase`)
- `studentView` gates student-only UI (quiz launch, option selection, sketch tools)
- Server-side `stripTrainerOnlyFields` ensures student serializer never includes `answerIndex`, `correct`, `explanation`, `why`
- `mapQuizQuestion` adds `answer` and `why` only when `isTrainer` (line 1072-1075)
- Student can submit attempt but cannot see correctness until trainer reveals
- `sendReaction` blocks `👏` if `!applauseAllowed` and emoji react if `!reactAllowed`
- `fireCelebration` blocks students entirely (line 492: `if (isStudent) return;`)

### Conflicts with Production-Hardening Work
- 2s polling interval (`startQuestionSync`) may be flagged as high-frequency API calling; production hardening may add rate limiting
- `quizState.parallelSolved` flag is client-side only; production hardening may enforce server-side parallel check before section progress
- `publishQuizEvent` localStorage fallback writes to `localStorage.mathify.quiz.event`; stricter CSP or private mode may break this
- `quizForceNext` trainer override bypasses parallel check client-side; production hardening may require server-enforced check with no client override

---

## 3. Trainer Guide

### Current Implementation
The trainer guide is a side panel showing planner progress, narrative, practice steps, and section completion. Key components:
- `guideState` object tracking `guide`, `progress`, `quiz`, `sectionCorrect`, `sectionRequired`, `sectionComplete`
- `renderGuide()` — conditional rendering based on `showTrainer` (trainer visible) or `showStudent` (student story visible)
- `trainerGuide` element hidden/show based on role and guide existence
- `studentStory` / `liveMeta` / `quizSectionProgress` visibility likewise role-gated
- `renderGuideConcepts()` renders concept index with completed/current styling; never shows answer keys/hints/explanations
- `renderPractice()` renders practice item list; also stripped of answer keys
- `renderProgress()` shows section correct/needed count and unlock status
- `clearGuide()` resets all guide state and hides all guide-related UI
- `captureGuide(session)` extracts `plannerGuide` from session DTO
- `refreshGuide()` fetches fresh guide data from server (`/trainer/sessions/{id}` or `/student/sessions/{id}`)
- `initSmartGuide()` initializes `window.MathifySmartGuide` if trainer + sessionId + `mathifyClassroomApi.getGuide` available
- `selectConcept(conceptId)` → `api.setGuideStep(currentSessionId, id)`
- `completeConcept(conceptId)` → `api.completeGuideStep(currentSessionId, id)`
- `onWrongAnswer(question)` → `board.queueQuestionText(clean)` via `MathifySmartGuide.onWrongAnswer`

Two guide subsystems:
1. **Legacy guide** (`#trainerGuide`, `#guideBody`, `#guideStoryTitle`, etc.) — session.js-driven, fetches via `apiRequest`
2. **Smart Guide** (`window.MathifySmartGuide`) — separate module, init via `MathifySmartGuide.init(sessionId)`, refreshes via `api.getGuide`

### What Works Well
- Role-gated visibility: trainer sees full guide with narrative, index, practice; student sees only current concept/beat narration
- `renderGuideConcepts` never renders answer keys, hints, explanations, trainer instructions, or misconceptions
- `renderPractice` similarly stripped; only shows stem/text of practice questions
- `canAct()` triple-checks role: user.role, api.viewerRole(), and URL `?view=student` / `?role=student`
- `guideSectionProgress` correctly locks until `sectionComplete` (correct >= required)
- Smart Guide `init`/`refresh`/`selectConcept`/`completeConcept` all go through server API with sessionId authority
- `onWrongAnswer` funnels wrong-answer board queue through `MathifySmartGuide` with `cleanQuestion()` sanitization (serializers.js line 106-116 guarantees no answer key/image-id leaks)

### What's Missing/Broken
- No fallback when `api.getGuide` returns `null` or empty — `renderGuide(data)` silently returns if `!data`
- Smart Guide `refresh` increments `refreshVersion` but has no UI feedback on refresh failure
- No concept/breadcrumbs persistence across session reload; `currentSessionId` is process-global
- `renderIndexBar` uses `pickId(['guideIndexBar', 'guideConcepts'])` — if neither exists, silently does nothing
- `collectNarration` / `renderNarrative` could accumulate very long strings; `MAX_NARRATIVE = 8000` limit exists but no truncation warning
- `renderProgress` counts only from server progress object; local attempt state is NOT inspected (by design)
- `clearNonIdChildren` keeps elements with `id` attribute — could cause stale node accumulation if guide is re-initialized
- No `guide.updated` realtime event handler in `handleSessionEvent`

### Required FE/BE/DB Changes
- **FE:** Add `guide.updated` event handler in `handleSessionEvent`; add refresh failure toast/UX; add `guideIndexBar` / `guideConcepts` ID defaults for older layouts
- **BE:** Add `/api/getGuide` endpoint documentation/implementation; ensure `getGuide` returns consistent shape with `guide.concepts`, `guide.progress`, `guide.indexBar`, `guide.story`, `guide.practice`
- **DB:** Store planner guide progress separately from quiz attempts; add `guide.version` or `guide.revision` for change tracking; store `indexBar` and `story` data

### Realtime Event Requirements
- **Missing:** `guide.updated` — would trigger `refreshGuide()` automatically without 2s poll
- **Missing:** `guide.step.selected` / `guide.step.completed` — would update local `guideState` and re-render index/progress without full re-fetch
- Existing: `refreshGuide()` polls server every 2s via `startQuestionSync`-adjacent mechanism (actually triggered by `quiz.question.changed` event in handleSessionEvent)

### Authorization Requirements
- `canViewTrainerInstructions` / `canEditPlanner` — only true for trainer/founder view (from `toSessionState` permissions)
- Student view (`showStudent`) only renders `beat.narration` and `concept.narration`; never shows index, practice list with answer material, or progress counts that include wrong answers
- `canAct()` ensures only non-students can call `selectConcept`/`completeConcept` via API
- `onWrongAnswer` → `cleanQuestion()` strips all forbidden keys; only `id`, `stem`, `image` (safe) cross to board
- Smart Guide API (`setGuideStep`, `completeGuideStep`) is trainer-authorized only

### Conflicts with Production-Hardening Work
- Smart Guide `refreshVersion` counter has no server-side validation; production hardening may add version field in DTO and reject stale refreshes
- `guideIndexBar` / `guideConcepts` DOM element expectations may conflict with CSP if IDs are dynamically injected
- Narrative text accumulation (`MAX_NARRATIVE = 8000`) could trigger string-length security policies in production hardening
- `canAct()` URL query-parameter check (`?role=student` / `?view=student`) may conflict with new auth middleware if role is now source-of-truth only from JWT

---

## 4. Session Checklist

### Current Implementation
The session checklist appears to relate to planner step tracking and progress gating. Key components from `session.js` and `smartGuide.js`:
- `guideState.sectionCorrect` / `guideState.sectionRequired` / `guideState.sectionComplete` tracking
- `applySectionProgress(progress)` updates `guideSectionCount` and `guideSectionLock` UI elements
- `guideSectionLock` text: "Next section locked until N correct answers in this section (M so far)" or "Section complete · next section unlocked"
- `guideSectionLock` class toggles `is-unlocked` when complete
- `quizSectionProgress` / `quizSectionCount` / `quizSectionLock` — duplicate/ mirrored display for quiz context
- `syncPracticeControls` sets quiz section lock state based on `guideState.sectionComplete`
- `trainerQuiz` serializer includes `attempts` and `reveals` slices
- `toTrainerSession` includes `planner: session.planner.map(...)` — full planner items
- `toStudentSession` includes `plannerGuide: plannerGuideFor(session, 'student')` — stripped guide
- `temporaryPlannerFixture.guideFor(session, role)` — dev fixture for planner guide reconstruction
- `plannerGuideFor` returns `undefined` if no `session.plannerGuide` exists (normal case)

### What Works Well
- Section progress correctly locks/unlocks based on correct answer count vs required (3 by default)
- `isRequiredQuestion(item)` checks `item.requiresCorrectAnswer === true`
- `syncPracticeControls` correctly disables Next when `sectionLocked`
- `renderProgress` in smartGuide.js counts from server progress object only (no local state)
- `guideSectionCount` / `guideSectionLock` UI consistently mirrors between legacy and smart guide subsystems
- `sectionComplete` triggers when `correct >= required`, allowing section advance

### What's Missing/Broken
- No explicit "checklist" UI element visible to either role — the "checklist" concept is internal state (`sectionComplete`) driving UI toggles
- No per-question "checklist" or "mastery" tracking beyond `requiresCorrectAnswer` flag
- No visual indicator of which specific questions remain in the section
- `guideState.progress` may diverge from actual server state after reload; no auto-sync mechanism beyond `refreshGuide` 2s poll
- `applySectionProgress` called from `captureGuide` but not from `refreshGuide` success path (only from `renderGuide` → `renderProgress`)
- `guideSectionLock` and `quizSectionLock` text are kept in sync manually; no shared state source
- No "restart section" or "reset section progress" functionality
- `trainerAttention` adds `planning_{sessionId}` attention item when planner steps remain open, but no UI widget to display this attention list

### Required FE/BE/DB Changes
- **FE:** Add visible checklist/progress UI component; add per-question attempt tracking display; add "reset section" action with confirmation
- **BE:** Add `/api/sessions/{id}/planner/progress` endpoint for checkpoint-style progress fetch; add `sectionCompleted` audit trail; add `plannerItems` with `done` status per item
- **DB:** Store planner items with `conceptId`, `step`, `done` boolean; store `sectionCorrect` / `sectionRequired` with per-session granularity; add `plannerProgress` table or equivalent

### Realtime Event Requirements
- **Missing:** `planner.updated` — would trigger local `refresh()` on `MathifySmartGuide` and update `guideState.progress` without full re-fetch
- **Missing:** `planner.step.completed` — would mark a single step as done and update progress counters
- Existing: `mathify:planner-updated` event listened by `MathifySmartGuide.onPlannerUpdated` → `refresh()` → `api.getGuide`

### Authorization Requirements
- `canEditPlanner` — only true for trainer/founder (from `toSessionState` permissions at serializers.js line 579)
- Student view cannot call `selectConcept` or `completeConcept` (guarded by `canAct()` in smartGuide.js line 118-141)
- `completeConcept` in smartGuide.js checks `canAct()` which returns false for students
- `toStudentSession` strips planner guide entirely for student role via `stripTrainerOnlyFields`

### Conflicts with Production-Hardening Work
- `temporaryPlannerFixture.guideFor` is a dev-only fixture; production hardening may remove or rename this service
- `guideSectionLock` / `is-unlocked` CSS class may conflict with new design system class naming conventions
- Planner `done` flag persistence may conflict with session replay/resume logic if not properly versioned
- `syncPracticeControls` section-locking logic may need to coexist with new competency-based progression systems

---

## 5. Shared Student Display

### Current Implementation
The shared student display refers to the view a student sees when connected to a shared session, and the mirror/trainer view of student actions. Key components:
- `view-student` CSS class (session.css lines 14-19): hides `.trainer-only` and `.quiz-split`; collapses quiz stage to single column
- `hideTrainerUi()` (session.js lines 103-112): removes `data-instruction` attributes and `.trainer-only` elements from DOM
- `studentView` flag: `params.get('view') === 'student' || user.role === 'student'`
- `isTrainer`: `(user.role === 'trainer' || user.role === 'founder') && !studentView`
- Role-revealed via `applyViewerRole()` from server state DTO `viewerRole`
- `participant(userId)` in serializers.js returns only `{ id, name }` — no contact, profile, pay data
- `toStudentSession` serializes only safe fields; `STUDENT_FORBIDDEN_KEYS` strips answer keys, explanations, trainer notes
- `toSessionState` builds `viewerRole: user ? user.role : 'anonymous'` and permissions object
- `roomVariantService.forSession` chooses skin for child's session; both viewers receive same variant
- `founderObserver: sessionAccess.publicState(session)` — observer identity visible but no private metadata
- `mediaPermissions` in `toSessionState` — studentCanToggleMedia, forceMicOn, forceCameraOn, studentMuted, studentCameraOff, version
- `reactionPermissions` — `studentCanReact`, `studentCanApplaud`, `version`
- `sketchPermissions` — `studentCanSketch`, `version`
- `canStudentSketch` controlled by `quizSketchPermission` in session.js (line 1499-1526)
- `canStudentApplaud` / `canStudentReact` from `reactionPermission.normalize()` in `toSessionState` (line 584-585)
- Board theme applied via `applyBoardTheme(theme)` and `randomizeBoardTheme()` — both roles see same theme

### What Works Well
- Role separation is strictly enforced: three distinct code paths (trainer, student, neither)
- `hideTrainerUi()` DOM removal is comprehensive — strips `data-instruction` and `.trainer-only` elements
- `applyViewerRole()` from server state is authoritative; URL params cannot override server-declared role
- `participant()` serializer returns only `{ id, name }` — no email, no avatar URL, no contact details
- `mediaPermissions` and `reactionPermissions` / `sketchPermissions` all flow from server-normalized permission service
- `roomVariantService` ensures both viewer roles see identical board skin (no role-based theme differentiation)
- `founderObserver` is visible but intentionally anonymous (no user IDs, contact data)

### What's Missing/Broken
- No student-facing "shared display" summary — student sees only their own view, no class-wide dashboard
- `founderObserver` is read from `sessionAccess.publicState()` — no documentation of what this returns exactly
- No visual indicator of other students in the session (only one student per session DTO)
- `mediaPermissions` fields like `forceMicOn` / `forceCameraOn` — no UI controls found in code review to exploit these
- `studentCanToggleMedia` / `canStudentToggleMedia` — no visible UI toggle discovered in code review
- `reactionPermissions` / `sketchPermissions` version tracking but no conflict-resolution logic when versions diverge
- `founderObserver` state has no realtime event (`founder.observer.changed`) beyond toast notification; no UI state update beyond what `handleSessionEvent` does (toast only)

### Required FE/BE/DB Changes
- **FE:** Add shared student summary UI (e.g., "3 students currently active"); add media toggle UI if `forceMicOn`/`forceCameraOn` are meant to be student-controllable; add "other students" indicator
- **BE:** Document `sessionAccess.publicState()` return shape; add `/api/sessions/{id}/observers` if founder observation needs richer UI; add student count to session state
- **DB:** Track active student count per session; store observer state with timestamps; add student presence tracking beyond simple joined/left

### Realtime Event Requirements
- `participant.joined` — Already handled (session.js line 2648-2654), alerts via `MathifySessionAlerts.ping()` and toast
- `participant.left` — Already handled (session.js line 2648-2654), same alert mechanism
- `founder.observer.changed` — Already handled (session.js line 2606-2622), reads state from server, toasts
- **Missing:** `session.student_count` — would update shared display of how many students are present
- **Missing:** `media.permissions.changed` — would update local `mediaPermissions` state when trainer toggles student mic/camera
- **Missing:** `reaction.permissions.changed` / `sketch.permissions.changed` — would update local permission flags when trainer toggles student reactions/sketch

### Authorization Requirements
- Student cannot see trainer notes, answer keys, or explanations (enforced by `stripTrainerOnlyFields` + `.view-student` CSS)
- Student cannot toggle media without trainer permission (`canToggleMedia: trainerView || media.studentCanToggleMedia`)
- Student cannot react or sketch without trainer permission (`canStudentReact`, `canStudentSketch`)
- Student cannot edit planner (`canEditPlanner: trainerView`)
- Server `reactionPermission.normalize()` and `sketchPermission.normalize()` are the source of truth for `studentCanReact` / `studentCanSketch`
- `applyViewerRole()` from server DTO `viewerRole` is overriding; student cannot inherit trainer controls via HTML injection

### Conflicts with Production-Hardening Work
- `founderObserver` visibility may conflict with new tenant-isolation policies if observer state includes tenant-specific data
- `mediaPermissions` student toggle flags may conflict with new consent/cookie policies in some jurisdictions
- `roomVariantService` same variant for both roles may need to change if A/B testing per-role themes is desired
- `participant()` returning only `{ id, name }` may need expansion if LMS integration requires avatar URLs — but would require careful security review

---

## 6. Realtime Sync

### Current Implementation
Realtime synchronization across the classroom UX. Key components:
- `window.classroomRealtime` — external bridge module; `connectSessionEvents()` falls back if unavailable
- `initRealtime()` — called on quiz launch; primes realtime bridge or falls back to local events
- `connectSessionEvents()` — connects to `window.classroomRealtime.connect({ sessionId, accessToken, since: sessionEventSeq, onEvent, onStatus })`
- `initLocalQuizEvents()` — BroadcastChannel + localStorage fallback when realtime bridge unavailable
  - `localQuizChannel = new BroadcastChannel('mathify:session:' + sessionId)`
  - `localEventKey = 'mathify.quiz.event'` with `storage` event listener
- `sessionEventSeq` — monotonically increasing sequence number; `Math.max(sessionEventSeq, event.seq)` keeps cursor forward
- `sessionEventPrimed` / `realtimePriming` — priming state to prevent duplicate connects
- `handleSessionEvent(event)` — dispatches on every received event; handles: quiz.launched, quiz.answer.revealed, quiz.completed/ended, question.changed, check.added, assistance.granted, option.selected, sketch.changed, sketch.permission.changed, board.shared, rtc.media.control.changed, network.check.completed, founder.observer.changed, badge.awarded, reaction.permission.changed, reaction.sent, shared.celebration, session.warning, participant.joined/left, session.ended
- `realtimeLink` — stored reference to bridge connection; `closeRealtimeLink()` on quiz exit
- `api.getSessionEvents(sessionId, 0)` — fetches historical events from server on initial connect
- `api.getSessionState(sessionId)` — fetch current state; used in `handleSessionEvent` for network/observer events
- `syncStudentQuestion()` — polls `/student/sessions/{id}` every 2s as fallback
- `startQuestionSync()` — same 2s polling for quiz state

### What Works Well
- Fallback path (BroadcastChannel + localStorage) works when realtime bridge is absent, ensuring basic event delivery
- `sessionEventSeq` prevents event replay on reload/reconnect; cursor always moves forward
- `onStatus: 'live'` toast notification when realtime bridge connects successfully
- Event map in `handleSessionEvent` is comprehensive — covers all 6 functional area event types
- `closeRealtimeLink()` safely closes bridge connection on quiz exit, preventing leaks
- `sessionEventSeq` advancement on `event.seq` ensures monotonic progress even if events arrive out of order
- `initRealtime()` priming logic prevents race conditions between local and bridge connects

### What's Missing/Broken
- No `window.classroomRealtime` implementation in codebase — it's an external bridge module; audit cannot verify its behavior
- No keepalive/ping mechanism; if bridge connection drops, no automatic reconnection logic beyond `realtimePriming`
- No per-event acknowledgment or ACK mechanism; at-least-once delivery semantics, but no idempotency beyond `sessionEventSeq`
- `syncStudentQuestion` 2s polling has no failure exponential backoff; could thundering herd on server restart
- `initLocalQuizEvents` localStorage fallback persists across page reloads; could deliver stale events from previous session if `sessionId` changes without clearing
- No event rate limiting; a burst of events could overwhelm client `handleSessionEvent` synchronous processing
- `revealQuizAnswer` → `publishQuizEvent('quiz.answer.revealed')` may fire before server attempt is fully committed; `refreshRevealResult` race condition
- No realtime presence sync beyond `participant.joined/left`; no shared cursor, no shared selection highlighting
- `closeRealtimeLink` called in `exitQuiz` but not in all code paths (e.g., session end without explicit quiz exit)

### Required FE/BE/DB Changes
- **FE:** Add keepalive/ping timeout and automatic reconnection with backoff; add event ACK/NACK; add idempotent event handling (dedupe by `event.seq` + `event.id`); add `realtime.connectionStatus` UI indicator
- **BE:** Add `/api/sessions/{id}/realtime/events` streaming or long-poll endpoint; add event schema validation; add per-event TTL/expiration; add connection state endpoint (`/api/sessions/{id}/realtime/status`)
- **DB:** Store event sequence per session; store event ACK flags per client/session; add connection metadata (connectedAt, disconnectedAt, clientVersion)

### Realtime Event Requirements (expanded)
Existing events (already mapped in `handleSessionEvent`):
- `quiz.launched`, `quiz.answer.revealed`, `quiz.completed`, `quiz.ended`
- `quiz.question.changed`, `quiz.check.added`
- `quiz.assistance.granted`, `quiz.option.selected`, `quiz.answer.saved`
- `quiz.sketch.changed`, `sketch.permission.changed`
- `board.shared`, `rtc.media.control.changed`, `network.check.completed`
- `founder.observer.changed`, `badge.awarded`
- `reaction.permission.changed`, `reaction.sent`, `shared.celebration`
- `session.warning`, `participant.joined`, `participant.left`, `session.ended`

Missing event types (identified gaps):
- `guide.updated` / `planner.updated` — for smart guide auto-refresh
- `quiz.timer.sync` — for server-owned timeout
- `quiz.attempt.created` / `quiz.attempt.updated` — for attempt state sync
- `session.student_count` — for shared display
- `media.permissions.changed` — for student mic/camera toggle sync
- `reaction.permissions.changed` / `sketch.permissions.changed` — for permission flag sync
- `board.strokes.added` / `board.strokes.removed` — for whiteboard sync

### Authorization Requirements
- Realtime connection requires `sessionId` and `accessToken` (from `window.MATHIFY_SUPABASE_ACCESS_TOKEN` or `window.MATHIFY_ACCESS_TOKEN`)
- `onEvent` callback runs for all events but `handleSessionEvent` has role-based gating built-in (e.g., `quiz.option.selected` only for trainer, `quiz.launched` branch only for student)
- `sessionEventSeq` is global per tab; no per-client sequencing — two tabs in same session could desync
- `accessToken` sourced from Supabase; no explicit refresh logic visible; token expiry could break realtime connection
- `handleSessionEvent` does not re-verify authorization per-event; assumes connection is already authenticated
- `founder.observer.changed` event payload is "signal only and never carries private identity fields" — good for privacy

### Conflicts with Production-Hardening Work
- BroadcastChannel + localStorage fallback may be disabled in production hardening (private mode, stricter same-origin policy)
- `sessionEventSeq` monotonic advancement may conflict with new event deduplication strategies (e.g., idempotency keys)
- `realtimeLink` management with `closeRealtimeLink()` / `connectSessionEvents()` may need refactoring for connection pool limits
- 2s polling (`syncStudentQuestion`, `startQuestionSync`) may conflict with new rate-limiting middleware on BE
- `localStorage.setItem(localEventKey, ...)` may be blocked in production hardening's stricter storage policies
- External `window.classroomRealtime` bridge may have versioning; production hardening may require version compatibility checks

---

## Summary of Critical Findings

### Security & Authorization (Strongest Aspects)
- Server-side `stripTrainerOnlyFields` in `serializers.js` is the definitive guard — student payloads never contain answer keys, explanations, or trainer notes
- `STUDENT_FORBIDDEN_KEYS` list is comprehensive and consistently applied across `toStudentSession`, `toStudentQuizTiers`, `toStudentCurriculum`
- `applyViewerRole()` from server DTO `viewerRole` prevents role spoofing via URL params
- `hideTrainerUi()` DOM removal is comprehensive and runs early in page load
- Role checks `isTrainer` / `studentView` guard every UI action path

### Technical Debt / Risk Areas
1. **2s polling interval** for quiz state sync (`startQuestionSync`, `syncStudentQuestion`) — no backoff, potential thundering herd, may conflict with production rate limiting
2. **External bridge dependency** `window.classroomRealtime` — not in this codebase; audit cannot verify realtime reliability; production may require fallback guarantees
3. **No event ACK/NACK** — at-least-once delivery but no idempotency beyond `sessionEventSeq`
4. **LocalStorage fallback persistence** — `mathify.quiz.event` storage could carry stale events across session boundaries
5. **`refreshVersion` counter** in Smart Guide has no server-side validation — production hardening may reject stale refreshes
6. **`quizForceNext` trainer override** bypasses parallel check client-side — production hardening may enforce server-side with no override

### Recommendations (Read-Only — No Modifications)
1. Add exponential backoff to 2s quiz state polls
2. Add `guide.updated` realtime event handler in `handleSessionEvent`
3. Add `session.student_count` and `media.permissions.changed` event types
4. Add event ACK mechanism with idempotent handling
5. Add keepalive/reconnect logic for realtime bridge
6. Review `quizForceNext` override for server-enforced parallel check
7. Add `realtime.connectionStatus` UI indicator
8. Document `sessionAccess.publicState()` return shape for observer UI

---
*End of Audit Report*