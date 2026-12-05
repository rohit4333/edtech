# Server Directory Exploration: Quiz, Attempts, Planner, Guide, Checklist, Teaching Mode, Topic Progression, Learning Progression

## Overview
This exploration covers all files related to quiz, attempts, planner, guide, checklist, teaching mode, topic progression, and learning progression in the server directory at `C:\Users\rohit\OneDrive\Documents\Default Project\server`, plus the classroom frontend at `C:\Users\rohit\OneDrive\Documents\Default Project\classroom`.

---

## 1. QUIZ MODULE (`server/quiz/`)

### `generator.js`
**Purpose:** Adaptive quiz generation system. Supports two paths:
- **Production:** Cloudflare Workers AI with trainer review before student exposure
- **Fallback:** Deterministic curriculum scaffold when Workers AI is unavailable

**Key Functions:**
- `generateAdaptiveQuiz(topic, currentMasteryScore, options)` - Generates adaptive quiz questions based on student mastery
- `difficultyForMastery(currentMasteryScore)` - Maps mastery score (0-100) to difficulty level (1-3)
- `calculateNextDifficulty(currentLevel, score)` - Adjusts difficulty based on performance
- `scoreFromAttempts(session)` - Calculates mastery score from quiz attempts
- `buildFallbackQuiz(topic, currentMasteryScore, options)` - Creates quiz using deterministic templates

**Difficulty Levels:**
- Level 1: Easy (0-39 score band), baseline recognition with small numbers
- Level 2: Medium (40-79 score band), +5% harder than Level 1, adds one reasoning step
- Level 3: Hard (80-100 score band), +25% harder than Level 2, requires transfer or two reasoning steps
- Unlock threshold: 80% (configurable) to advance to Level 3

### `moderation.js`
**Purpose:** Lightweight content gate for Cloudflare-generated quiz drafts. Prevents unsafe or privacy-breaking content from entering the review queue. The trainer still approves every draft.

**Checks:**
- Forbidden trainer-only fields (trainerInstructions, misconception_watch, answerKey, etc.)
- Empty content detection
- Content length limit (8000 chars)
- Personal data/social links detection

### `templates.js`
**Purpose:** Curriculum catalogue for adaptive quiz generation. Keeps curriculum objectives, difficulty contracts, and deterministic fallback questions.

**Features:**
- Three curriculum objectives (ratio equivalents, part value checks)
- Three difficulty levels with instructional templates
- Deterministic question generation using seed-based randomness
- Question shape builder with option shuffling
- Self-practice batch difficulty ramp factor

---

## 2. ATTEMPTS & QUIZ ATTEMPTS

### `db/schema.sql` - `quiz_attempts` table
```sql
create table if not exists public.quiz_attempts (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.quiz_questions(id) on delete cascade,
  student_id uuid not null references public.users(id),
  option_index smallint not null,
  correct boolean not null,
  created_at timestamptz not null default now()
);
```

**Indexes:**
- `quiz_attempts_question_idx` on question_id
- `quiz_attempts_student_idx` on student_id

**Student-safe view:** `student_quiz_attempts` - Students can read their own attempts but `correct` column is revoked from the Data API role.

### `masteryGating.js` - Mastery gating system
**Purpose:** Determines topic progression based on quiz performance.

**Key Functions:**
- `checkMasteryGating(studentId, topicId, currentQuizScore, thresholdOverride, currentLevel)` - Checks if student has mastery to advance
- `applyMasteryGating(session, currentQuizScore, topicId, currentLevel)` - Applies gating decision to session
- `scoreFromAttempts(attempts)` - Calculates percentage from attempt records
- `levelFromSession(session)` - Extracts difficulty level from session state

**Progression Rules:**
- Level 1 → Level 2: Score ≥ 50 (or configured level2UnlockThreshold)
- Level 2 → Level 3: Score ≥ 80 (unlockThreshold, configurable)
- If score below threshold: `reteach_required` status, same topic stays
- If score meets threshold: `unlocked_next` status, next topic assigned by curriculum service

**Level Thresholds:**
- Level 1 basics: 80% (default)
- Level 2 moderate: 50% (configurable)
- Level 3: No published progression rule yet, stays in trainer-led reteach

---

## 3. PLANNER MODULE (`server/services/weeklyPlannerService.js`, `server/routes/lmsPlanner.js`)

### `weeklyPlannerService.js`
**Purpose:** Auto-selected early-years weekly planner. Generates structured weekly plans for Math, Coding, and English subjects.

**Key Features:**
- **Planner generation** via AI with rigorous validation
- **Caching system** with versioned pointers (`cacheKeyFor`, `pointerKeyFor`)
- **Fallback planners** for Math, Coding, and English when AI is unavailable
- **Strict validation** of planner output (forbidden keys, forbidden text, unsafe activities)
- **Standards alignment** against approved registry
- **Token budget** enforcement (≤5000 tokens, ~20KB UTF-8)

**Planner Structure:**
```json
{
  "meta": { title, subject, curriculumSlug, gradeSlug, topic, ageBand, theme, tone, standardsFramework, promptVersion },
  "hero": { title, subtitle, emoji, colorTheme },
  "standards": [{ code, label, strand, framework, ageBand }],
  "week": {
    "days": [{ day, narrative, emoji, activities: [...] }]
  },
  "materialsMasterList": [{ name, quantity, preparation }],
  "observationTracker": [{ id, label, criteria, standardCodes }],
  "homeConnection": { title, familyNote, conversationStarters, printLabel },
  "safetyNotes": [{ title, detail }]
}
```

**Daily Structure (5 days):**
- Each day: 4-6 activities including play, story, making, reflection
- Activities have: title, emoji, icon, color, durationMinutes, instructions, materials, iCan, differentiation (support/core/stretch), observation, standardCodes

**Subject Variants:**
- **Math:** Standard math planner with block templates
- **Coding:** Step cards, choice cards, paper bots, bug hunts
- **English:** Word hunt, note reading, caption writing, speaking cards

### `lmsPlanner.js` - LMS Planner API Routes
**Endpoints:**
- `GET /planner` - Read active planner (student/founder/planner_agent/trainer)
- `GET /planner-guidance` - Trainer guidance from assigned planner (suggested edits, hint additions)
- `POST /planner/regenerate` - Founder regenerate planner (archives old, creates new version)
- `PATCH /planner` - Founder edit planner (new immutable version)
- `GET /planner-suggestions` - Planner agent suggestions (founder/planner_agent only)
- `POST /planner-suggestion` - File planner idea (planner_agent, pending founder review)
- `POST /planner-suggestion/:id/decide` - Founder decides on planner idea

**Key Concepts:**
- Founder-only: generation, regeneration, editing
- Trainer: can trigger generation when no active planner exists
- Student/parent: read-only, get honest "unavailable" if no planner generated
- Planner agent: paused until founder re-enables; can file suggestions for founder review

### `plannerReadService.js` - Read-Only Planner Views
**Purpose:** Read-only views of stored weekly planners. No generation, editing, or archiving.

**Functions:**
- `readActive(input)` - Read the active planner for a selection
- `guidanceFrom(record)` - Extracts suggested edits and hint additions from stored planner

### `plannerAgentService.js` - Planner Agent Suggestion System
**Purpose:** Agent authoring is paused by founder rule. The desk may read the queue and founder may decide on existing ideas, but no agent mutation may write a planner or file a new idea.

**Key Features:**
- `AUTHOR_PROFILES = ['planner_designer']` - Only explicit MCP service identity can file ideas
- `list(input)` - List planner agent suggestions
- `propose(input, actor, profile)` - File an alternate idea (pauses if mutations disabled)
- `decide(id, decision, actor)` - Founder accepts or rejects a suggestion

---

## 4. GUIDE MODULE (Topic Progression & Checklist)

### `db/schema.sql` - `planner_items` table
```sql
create table if not exists public.planner_items (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  label text not null,
  done boolean not null default false,
  position smallint not null default 0
);
```

**Index:** `planner_items_session_idx` on session_id

### `db/supabase.js` - Guide State Management
**Functions:**
- `getGuideState(sessionId)` - Derives guide state from planner items and stored guide_state
- `setGuideState(sessionId, conceptId)` - Sets the current concept ID in guide state
- `deriveGuideState(items, override)` - Derives indexBar, currentConceptId, currentStep from planner items
- `listPlannerItems(sessionId)` - Lists all planner items for a session

**Guide State Structure:**
```json
{
  "currentConceptId": "concept-id-or-null",
  "indexBar": [
    { id, conceptId, label, position, step, completed, current }
  ],
  "currentStep": number
}
```

### `trainer.js` - Guide Endpoints
**Endpoints:**
- `GET /sessions/:sessionId/guide` - Read guide state
- `PATCH /sessions/:sessionId/guide/step` - Move to a different concept step
- `POST /sessions/:sessionId/guide/complete` - Mark a concept as completed
- `PATCH /sessions/:sessionId/planner` - Edit planner items (founder/trainer)

**Guide Progression Rules:**
- Concepts are completed when `minimumCorrectPerSection` (default 3) correct answers are recorded
- Section is complete when `correct >= required`, unlocking the next section
- `unlockedNext: section.complete && currentIndex < guide.concepts.length - 1`
- `complete: section.complete && currentIndex === guide.concepts.length - 1`
- Students only see current concept; future concepts are hidden
- Trainer sees all concepts with completion status

### `smartGuide.js` (classroom frontend)
**Purpose:** Trainer/founder-only reading surface for the unified infinite canvas. Reads server facade and writes only step pointer or completion flag.

**Features:**
- **Index bar** rendering with current/completed step highlighting
- **Narrative** rendering from story beats
- **Practice** question list rendering
- **Progress** tracking (correct/required for section completion)
- **Step selection** and **completion** via API calls
- **Role gating** - Students cannot act on the guide
- **Event listening** - Listens for `mathify:planner-updated` events

**API Operations:**
- `init(sessionId)` - Initialize guide for a session
- `refresh()` - Refresh guide data from server
- `selectConcept(conceptId)` - Move to a specific concept
- `completeConcept(conceptId)` - Mark concept as completed
- `onWrongAnswer(question)` - Handle wrong answer (board question queue)

### `api.js` (classroom) - Classroom API Guide Methods
**Methods:**
- `getGuide(sessionId)` - Read guide state from `/trainer/sessions/:sessionId/guide`
- `setGuideStep(sessionId, conceptId)` - Move to concept step via `PATCH /trainer/sessions/:sessionId/guide/step`
- `completeGuideStep(sessionId, conceptId)` - Mark concept complete via `POST /trainer/sessions/:sessionId/guide/complete`

### `index.html` (classroom) - Guide UI Elements
**DOM Elements:**
- `id="trainerGuide"` - Guide container
- `id="guideIndexBar"` - Step index bar with `sg-step` items
- `id="guideNarrative"` - Story narrative display
- `id="guideSectionCount"` - Shows `gained / needed` correct answers
- `id="guideSectionLock"` - Locked/unlocked status indicator
- `id="guidePractice"` - Practice questions list
- `id="guideCurrentConcept"` - Current concept title
- `id="guideCurrentQuestion"` - Current question ID
- `id="guideCompleted"` - Completed question count

**Progression Visuals:**
- `is-unlocked` class on lock when section complete
- `is-current` class on current step
- `is-completed` class on completed steps
- Text: "Section complete · next section unlocked." or "Next section locked until N correct responses in this section (X so far)"

---

## 5. TEACHING MODE & TOPIC PROGRESSION

### Mastery-Based Progression (`masteryGating.js`)
**Teaching Mode:**
- Adaptive difficulty based on student mastery scores
- Three-level progression system (easy → medium → hard)
- Trainer-mediated reteach when mastery not achieved

**Topic Progression Flow:**
1. Student starts at Level 1 on a topic
2. Quiz attempted, score calculated
3. If score ≥ 80%: Unlock next topic, advance to Level 2
4. If score 50-79%: Stay on current topic, Level 2 becomes available
5. If score < 50%: Re-teach required, stay on current topic at Level 1
6. Level 2 mastery (50%+) unlocks Level 3
7. Level 3 (80%+) gates advancement to next module

**Learning Progression Schema:**
- `studentId`, `topicId`, `currentScore`, `currentLevel`, `threshold`, `requiredScore`
- `rule`: one of `level_1_basics_mastered`, `level_2_moderate_mastery`, `level_3_trainer_review`
- `unlockedNext`: boolean
- `reteachRequired`: boolean
- `nextTopicId`: null or topic identifier
- `status`: `unlocked_next` or `reteach_required`
- `note`: human-readable progression note
- `checkedAt`: timestamp

### Weekly Planner Topic Progression (`weeklyPlannerService.js`)
**Topic Handling:**
- Topic comes from child profile's `schoolChapter`
- Topic shapes the generation prompt but is **deliberately absent** from the immutable cache key
- This ensures a registered planner is never regenerated silently when a profile chapter changes
- Topic is stored in the record for reference but doesn't trigger regeneration

**Selection Resolution:**
```javascript
function resolveSelection(input) {
  const resolved = catalog.resolve(value.curriculum || value.curriculumSlug, value.grade || value.gradeSlug);
  // Sets: subject, curriculumSlug, gradeSlug, topic, ageBand, theme, tone, standardsFramework
  // Also sets: subjectLabel, subjectWorkspace
}
```

---

## 6. CHECKLIST SYSTEM

### Planner Items Checklist (`db/planner_items`)
**Structure:**
- Each item has: `id`, `session_id`, `label`, `done` (boolean), `position`
- Items are ordered by position (0, 1, 2, ...)

**Operations:**
- `listPlannerItems(sessionId)` - Get all items for a session
- `updatePlannerItem(id, patch)` - Update item (e.g., `{ is_completed: true }`)
- Trainer can mark items complete via `PATCH /sessions/:sessionId/planner`
- Guide completion `POST /sessions/:sessionId/guide/complete` marks concept as completed

### Quiz Section Checklist
**Progression Rules:**
- Section requires `minimumCorrectPerSection` (default 3) correct answers
- Three correct answers in a section unlock the next section
- Wrong answers do not end the section; trainer explains on board
- Retest replaces failed question with fresh AI question on same section
- Section completion: `correct >= required`

**Student View Checklist:**
- Only current concept/beat visible
- No answer keys, hints, explanations, or trainer notes
- Future concepts hidden
- Progress shown as `X / N` correct answers

**Trainer View Checklist:**
- All concepts visible with completion status
- Index bar with current/completed highlighting
- Narrative story thread
- Practice questions per concept
- Section lock/unlock status

---

## 7. CLASSROOM FRONTEND (`classroom/` directory)

### `smartGuide.js`
Trainer/founder-only guide surface for the unified canvas. Features:
- Index bar with step highlighting
- Narrative story rendering
- Practice question listing
- Section progress tracking
- Step selection and completion
- Event listening for planner updates

### `session.js`
Main classroom session handler. Features:
- Quiz mode with answer hiding from students
- Guide state management (captureGuide, refreshGuide, renderGuide)
- Smart guide integration (initSmartGuide, refreshSmartGuide)
- Section progress tracking (applySectionProgress)
- Practice control synchronization (syncPracticeControls)
- Quiz phase management (setQuizPhase)
- Hint granting (grantHint, showQuizHint)

### `api.js`
Classroom API client. Features:
- `getGuide(sessionId)` - Read guide state
- `setGuideStep(sessionId, conceptId)` - Move guide step
- `completeGuideStep(sessionId, conceptId)` - Mark concept complete
- `getSessionState(sessionId)` - Get session state
- `getSessionEvents(sessionId, since)` - Get session event stream
- `endSession(sessionId)` - End a session
- `revealQuestion(sessionId, questionId)` - Reveal question answers
- `startReteach(sessionId, reason)` - Start reteach mode

### `index.html` Guide UI
- `guideIndexBar` - Step navigation
- `guideNarrative` - Story text
- `guideSectionCount` - Progress counter
- `guideSectionLock` - Lock status
- `guidePractice` - Practice questions
- `guideCurrentConcept` - Current concept title
- `guideCurrentQuestion` - Current question ID
- `guideCompleted` - Completed count

---

## 8. RELATED FILES & THEIR PURPOSES

### `server/db/mock.js`
Mock data and services for testing. Includes:
- `listPlannerItems`, `updatePlannerItem`, `getGuideState`, `setGuideState` mock implementations
- Mock guide state derivation similar to supabase.js

### `server/routes/trainer.js`
Trainer routes including guide endpoints and planner management.

### `server/routes/student.js`
Student routes including quiz answer handling and progression.

### `server/services/curriculumCatalog.js`
Curriculum registry with:
- 60+ curriculum boards (CBSE, ICSE, IB, IGCSE, Common Core, etc.)
- Family styles, notations, pedagogies, illustration contexts
- Grade sets per curriculum
- Seven legacy profile names for prompt context
- Aliases for curriculum lookup

### `server/services/subjectCatalog.js`
Subject dimensions:
- Math, Coding, English three views
- Strands, workspaces, descriptions
- Normalization and alias handling

### `server/services/masteryGating.js`
Mastery-based topic progression (see section 5).

### `server/db/schema.sql`
Complete PostgreSQL schema including:
- quiz_templates, quizzes, quiz_questions, quiz_attempts, quiz_drafts, quiz_reveals
- planner_items, guide_state (via service layer)
- All RLS policies for founder/trainer/student separation

---

## Summary Diagram: Data Flow

```
Student Quiz Attempts
       ↓
Mastery Gating → Topic Progression Decision
       ↓
Curriculum Service → Next Topic Assignment
       ↓
Planner Generation (weeklyPlannerService)
       ↓
Planner Items (checklist) → Guide State
       ↓
Guide UI (indexBar, narrative, practice, progress)
       ↓
Student sees only current concept
Trainer sees all concepts with completion status
       ↓
Step completion → Section unlock (3 correct → next section)
```

---

## Key Directories Not Found
- `server/classroom/` - No classroom directory exists in the server folder (it exists at project root)
- The classroom frontend files are at `C:\Users\rohit\OneDrive\Documents\Default Project\classroom\`