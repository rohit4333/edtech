# Classroom Directory File Analysis

## Overview
This directory contains the Mathify 1:1 session classroom interface, with files organized around the core session experience: whiteboard, quiz mode, guide/planner, subject workspaces (math/coding/english), and engagement/celebration features.

---

## Core Session Files

### `app.js` (2170 lines)
The main application module handling:
- **Session context** - Loads session state, applies subject, media permissions, observer state
- **Timers** - Class clock, session timing, step timers with server-anchored timing
- **Chat** - Message sending and polling
- **Panels** - Sheet layer management (chat, people, recap, end class)
- **End class flow** - Recap saving, recording links, session ending
- **Media controls** - Microphone, camera, screen sharing with trainer lock logic
- **Whiteboard** - Full annotation system with infinite canvas, stroke management, undo/redo, page navigation, zoom, clearing
- **Shortcuts** - Keyboard shortcuts (Ctrl+/-, Ctrl+0, Ctrl+Z/Y, P/H/E keys)
- **Quick actions** - Copy session link, recording link, parent notification, badge awarding, board export
- **Exports `window.classroomSession`** - Read-only module hooks for diagnostics and other modules

Key quiz-related logic (lines 1436-1437):
- "Quiz mode is handled in session.js so the board can be hidden cleanly."

Key whiteboard visibility logic (lines 204-209):
- Keeps whiteboard out of stage while subject workspace is active
- An in-progress math quiz owns board visibility - does not override on state refresh

### `api.js` (555 lines)
The classroom API client providing authenticated requests to the backend:
- **Token management** - Role detection, token storage, refresh
- **Session state** - `getSessionState()`, `getSessionEvents()`
- **Whiteboard operations** - `getWhiteboardPages()`, `addWhiteboardPage()`, `focusWhiteboardPage()`, `appendWhiteboardStrokes()`
- **Guide operations** - `getGuide()`, `setGuideStep()`, `completeGuideStep()`
- **Quiz operations** - `revealQuestion()`, `startReteach()`, `grantHint()`, `selectQuizOption()`, `saveQuizSketch()`
- **Board sharing** - `shareBoard()`
- **Media permissions** - `setMediaPermission()`, `setTrainerMediaState()`
- **Reaction/celebration** - `sendReaction()`, `sendCelebration()`
- **End session** - `endSession()`
- **Code/IDE operations** - `getCodeChallenge()`, `createCodeChallenge()`, `checkCode()`, `getIdeState()`, `saveIdeState()`
- **English workspace** - `getEnglishWork()`, `saveEnglishWork()`

### `canvasStore.js` (534 lines)
Infinite canvas persistence store managing:
- **Whiteboard pages** - initialization, current page tracking, stroke persistence
- **Quiz question cards** - bounded data URL plus six numeric/plane fields only (no question text, options, answer keys)
- **Delta normalization** - `draw`, `erase`, `undo` operations with target ID validation
- **Image handling** - data URL validation for embedded images
- **Remote page/stroke application** - server-driven persistence with conflict handling
- **Exposes `window.MathifyCanvasStore`** with `init()`, `pages()`, `current()`, `setCurrent()`, `findPage()`, `addPage()`, `appendStrokes()`, `subscribe()`

### `session.js` (1385 lines)
The 1:1 session layer handling:
- **Viewer role determination** - student/trainer/founder from URL params or JWT
- **Trainer UI hiding** - removes trainer-only controls when student view
- **Trainer notes** - loads and renders planner guide instructor notes
- **Guide system** - legacy guide rendering (trainer-only story/ concepts/ progress)
- **Quiz mode** - full quiz engine with question flow, scoring, phases
  - Question bank management
  - Phase lifecycle (answering → awaiting reveal → revealed → reteach → recheck → complete)
  - Student answer submission and feedback
  - Trainer actions (hint, reveal, retest, new check, force next)
  - Quiz scratch tools (separate permission from full whiteboard)
  - Mirror sketch surface for trainer
  - Section progress tracking (locked until 3 correct answers)
  - Readiness tracking (percentage based on correct answers)
- **Smart Guide** - trainer/founder-only reading surface (separate from legacy guide)
- **Exports `window.classroomSession`** with extensive APIs including `smartGuide()`, `canvasStore()`, and all quiz controls

---

## Subject Workspace Files

### `codingIde.js` (746 lines)
Coding workspace for subject = "coding":
- **IDE code editor** with syntax highlighting, line numbers, gutter
- **Challenge system** - loaded from server, with hidden tests (never sent to student)
- **Run checks** - server-side code validation
- **Save/load IDE state** with versioning and conflict detection
- **Shared editing** - ownerId-based collaboration (trainer can enable shared mode)
- **Quiz mode** - "practice check" for coding subject
  - `launchQuizChallenge()` - hides board, shows IDE stage
  - `exitQuizChallenge()` - returns to board mode
  - `setQuizMode()` - toggles "Practice check · coding" label
  - `toggleLock()` - locks/unlocks editor for student
  - `handOver()` - hands control over to student
- **Subject change handling** - when subject changes away from coding, quiz mode auto-exits

### `englishWorkspace.js` (555 lines)
English communication workspace for subject = "english":
- **Reading, writing, speaking, vocabulary** fields
- **Responses** and **revisions** tracking
- **Timer** for speaking exercises (60s default)
- **Vocabulary chips** with custom word bank
- **Feedback saving** - only trainers can save feedback
- **Quiz mode** - no separate quiz mode (english uses different assessment)

---

## Whiteboard & Checklist

### `board.css` (644 lines)
Whiteboard styling including:
- **Page layout** - `.paper`, `.pages`, `.sheet-page` 
- **Bar models** - ratio visualization
- **Ratio table** - double number line visualization
- **Checklist** (lines 510-550) - styled checklist component
  - `.checklist` container with border, rounded corners, cream background
  - `.checklist ul` - flex column with gap
  - `.checklist li` - flex row with gap, muted color
  - `.tick` - checkbox style (12x12 white border, rounded)
  - `.checklist p` - trailing paragraph with faint color
- Found in index.html page 3 (bead mix problem) - checklist for "Before you solve" items

### `index.html` (1237 lines)
Main HTML page with:
- **Top bar** - session info, recording timer, call join, subject workspace toggle, share buttons, end session
- **Trainer guide** (lines 380-425) - dev fixture guide with story, concepts, practice, progress tracking
  - "TEMPORARY DEV FIXTURE" badge indicates this is a development placeholder
  - Toggle button shows/hide guide body
  - Index bar, narrative, practice items, section progress/completion
- **Whiteboard stage** (lines 636-974) - ratio bar models, double number line, bead mix checklist
  - Page 1: Warm-up ratio problem (3:5, shorter piece 18cm)
  - Page 2: Build ratio problem (scale both sides, double number line)
  - Page 3: Your turn - design a bead mix (4:7 ratio, 44 total beads)
  - **Checklist** on page 3 (lines 946-953): "Before you solve" with 3 items + 3 min timer + "we share one bar"
- **Quiz mode stage** (lines 997-1197) - hidden by default, appears when quiz live
  - Student view: question, sketch canvas, options, submit, hint, skip
  - Trainer view: question mirror, controls (reveal, retest, new check, next), section progress, readiness
  - Whiteboard is hidden during quiz (`document.body.classList.contains('quiz-live')` check)
- **Trainer panel** (lines 976-994) - hidden notes sidebar
- **Engagement/celebration layer** - reactions and style celebrations
- **Subject workspaces** - coding and english sections (hidden unless subject matches)

### `connect.js` (1325 lines)
Camera check / preflight page:
- **Two-phase entry**: camera check first, then classroom entry
- **Media permission handling** - mic/camera controls, trainer-locked state
- **Connection speed check** - network meter with required thresholds
- **Trainer handoff** - `goToClassroom()` transitions from camera check to classroom
- **Student waiting** - watches for trainer to open whiteboard
- **Role-based UI** - shows/hides trainer-only / student-only elements
- **Subject determination** from URL params, stored state, or mock credentials
- **Board open publication** - signals trainer's intent to open whiteboard

---

## Guide & Checklist Systems

### `smartGuide.js` (439 lines)
**Mathify Smart Guide** - trainer/founder-only reading surface for the unified infinite canvas:
- **Purpose**: Reads the server facade and writes only a step pointer or completion flag
- **Never authors planner content** - purely consumptive
- **Features**:
  - Index bar showing current concept steps with current/done markers
  - Narrative rendering (story thread, beat narration)
  - Practice items / concepts listing
  - Section progress tracking (e.g., "3 / 3 correct required")
  - Section lock/unlock until required correct answers reached
  - Concept selection (`selectConcept()`) and completion (`completeConcept()`)
  - `canAct()` check ensures only non-students can use it
  - Integration with `window.MathifySmartGuide` exposed to other modules
- **API methods**: `init()`, `refresh()`, `selectConcept()`, `completeConcept()`, `onWrongAnswer()`, `renderGuide()`
- **Data boundaries**: Only ids and safe work artifacts cross the wire; no quiz options, answer keys, narration, explanations, notes, money or permissions

### `board.css` checklist styling (lines 510-550)
- Visual style for the "Before you solve" checklist on whiteboard page 3
- Uses `.tick` class for checkbox-style items
- Cream background, rounded corners, muted text color

---

## Quiz Mode

The quiz system is deeply integrated across multiple files:

### Key Quiz Files:
1. **`session.js`** - Core quiz engine (phase lifecycle, question flow, answer submission, trainer controls)
2. **`app.js`** - Quiz mode integration (hides board when quiz live, line 1828: `if (document.body.classList.contains('quiz-live')) return;`)
3. **`api.js`** - Quiz API operations (`revealQuestion()`, `startReteach()`, `grantHint()`, `saveQuizSketch()`, `selectQuizOption()`)
4. **`codingIde.js`** - Coding subject quiz mode (practice checks in IDE)
5. **`connect.js`** - Quiz launch from camera check phase

### Quiz Flow (from session.js):
1. **Launch** - Trainer starts quiz, `quizState.serverLive` becomes true
2. **Student joins** - Student sees quiz stage, can attempt questions
3. **Answering phase** - Student selects option, submit button enabled
4. **Trainer reveals** - `quizReveal()` shows correct answer key (trainer only)
5. **Reteach/recheck** - `quizRetest()` or `quizNewCheck()` generates fresh question on same concept
6. **Section progress** - Tracks correct answers; locked until 3 correct in a section
7. **Completion** - When section complete, next section unlocks
8. **Exit** - `quizExit` returns to whiteboard mode

### Quiz-Related API Calls (api.js):
- `/trainer{sess}/quiz/reveal` - Reveal answer for a question
- `/trainer{sess}/quiz/reteach` - Generate reteach question
- `/trainer{sess}/quiz/hints` - Grant hint to student
- `/student{sess}/quiz/selection` - Student submits answer choice
- `/sess{sess}/quiz/sketch` - Save student sketch ink
- `/sess{sess}/end` - End session with quiz score

---

## Teaching Mode & Self-Teaching Mode

### Teaching Mode
- **Trainer-led instruction** with full control over:
  - Whiteboard annotation and page navigation
  - Quiz launch and question flow
  - Guide/concept progression tracking
  - Trainer notes (hidden from student)
  - Media controls (mic/camera locking)
  - Badge awards and celebration events
  - Session ending and recap saving

Key indicators of teaching mode:
- `document.body.classList.contains('quiz-live')` - quiz is active, board hidden
- `.trainer-only` CSS class controls visibility of instructor-only elements
- `.student-only` CSS class controls visibility of student-facing elements
- `viewerRole` from API determines role-based UI
- `isTrainer` flag from `window.classroomSession`

### Self-Teaching Mode
Appears to be related to the **checklist system** and **independent practice**:
- **Checklist on whiteboard page 3** ("Before you solve" with 3 items, 3 min timer, "we share one bar")
- **Engagement reactions** - student can send emoji reactions (💡, 🤔, ✅, 👏, ⭐, 🎉, 🥳, ❤️, 🔥)
- **Celebration styles** - paper ribbons, origami balloons, drum pulse, star shower, torn confetti, milestone seal
- **Quiz practice badge** - appears when a required question is answered, prompts "Let's try this one together!"
- **Board hint** - "Pick a tool and annotate the board" disappears once student starts drawing

The "self-teaching" aspect is supported by:
1. **Checklist** - student can work through structured steps independently
2. **Engagement reactions** - student can celebrate their own moments
3. **Quiz practice badge** - "Practice Question: Let's try this one together!" appears for practice checks
4. **Whiteboard hints** - initially guides, then fades (`boardHint.is-gone` class)
5. **Timer** - on page 3 of whiteboard (3 minutes mentioned in checklist)

### "Teaching mode" vs "Self-teaching mode" distinctions:
- **Teaching mode**: Trainer has full control, guide visible, quiz can be launched, whiteboard shared
- **Self-teaching mode**: Student works through checklist independently, can use engagement reactions, may have quiz practice checks appear, whiteboard hints fade as student engages

---

## Other Files

### `codingIde.css` - Styling for coding IDE workspace
### `englishWorkspace.css` - Styling for english communication workspace
### `engagement.js` - Celebration and reaction system (emoji reactions, style celebrations, sound)
### `engagement.css` - Celebration layer styling
### `smartGuide.css` - Not found as separate file, styles may be in engagement.css or injected dynamically
### `subjectCopy.js` - Not fully read, likely handles subject-specific copy/recap generation
### `preflight.html/preflight.js` - Pre-entry page (not in classroom directory directly)
### `livekit.js` - LiveKit integration for video/audio
### `realtime.js` - Real-time data synchronization
### `networkCheck.js` - Connection speed verification
### `camera-background.js` - Camera background styling
### `tokens.css` - Shared design tokens
### `room.css`, `roomVariants.css` - Room/layout variants
### `panels.css`, `session.css` - Panel and session styling
### `call.css`, `connect.css` - Call and connect page styling
### `board.css` - Already analyzed above
### `index.html` - Already analyzed above

---

## Summary of Requested Topics

| Topic | Files | Purpose |
|-------|-------|---------|
| **Whiteboard** | `app.js`, `api.js`, `canvasStore.js`, `board.css`, `index.html`, `session.js` | Infinite canvas for ink annotation, page management, stroke persistence, checklist display, board sharing |
| **Quiz** | `session.js`, `app.js`, `api.js`, `codingIde.js`, `connect.js` | Question flow, phase lifecycle, answer submission, trainer controls (reveal, hint, retest), score tracking |
| **Guide** | `session.js`, `smartGuide.js`, `index.html` (trainer guide section) | Planner guide with concept progress, section locking, narrative, practice items; smart guide is trainer-only reading surface |
| **Checklist** | `board.css`, `index.html` (page 3) | "Before you solve" checklist with tick items, timed practice on bead mix problems |
| **Teaching mode** | `session.js`, `app.js`, `connect.js`, `api.js` | Trainer-controlled whiteboard, quiz launch, guide progression, media locking, badge awards |
| **Self-teaching mode** | `index.html` (page 3 checklist), `engagement.js`, `board.css` | Student-independent work through checklists, engagement reactions, practice badge hints, fading board hints |