# Mathify — rendered page review

Date: 2026-12-01
Runtime: `DATABASE_MODE=mock`, server on `http://127.0.0.1:4014` (portable Node 20.19.5)
Mode: UI/page walk-through with real HTTP + real login flows. No live Supabase writes were made in this pass; the live E2E pass was already completed earlier (`FINAL-E2E-REPORT.md`).

70 full-viewport screenshots are in this folder. Each file is named after the surface.

## How the run was done

1. Booted the real Express app in mock mode with demo seeds:
   `DATABASE_MODE=mock PORT=4014 node server/index.js`
2. Signed in through the real login form for each role (trainer, student, parent, RM, planner, founder), using the demo accounts.
3. Opened every page/route and every dashboard nav section, recording console errors, missing assets, empty states and visible text.
4. Ran the real trainer join flow: trainer dashboard → preflight → shared camera page → whiteboard (`Open whiteboard`), then the student join flow from the student desk.
5. Ran Lighthouse on the landing page, the student classroom and the parent balance page.
6. Checked auth gates and role boundaries with real API calls.

## Page inventory

### Public site

| #   | Surface              | Result          | Notes                                                                                   |
| --- | -------------------- | --------------- | --------------------------------------------------------------------------------------- |
| 01  | Landing `/`          | Good            | Clear 1:1 pitch, demo booking form, exact `Mathify.` wordmark. Lighthouse 0.96 / 1 / 1. |
| 02  | Pricing              | Good, one drift | Packs and discounts correct; contains dev copy "Mock checkout adds sessions…".          |
| 03  | Contact              | Good            | Same booking frame as landing; WhatsApp CTA is a dead anchor when unconfigured.         |
| 04  | Apps (surface index) | Good            | Lists student, trainer, classroom, RM, LMS, planner, parent, mastery, founder.          |
| 05  | Login                | Good            | Real form, role destination, demo button is dev-only via `/api/auth/demo`.              |
| 06  | Register             | Good            | Student/trainer/RM signup; staff accounts wait for founder approval.                    |
| 07  | Password reset       | Good            | Email OTP + one-time token; dev fallback is labelled.                                   |
| 08  | View chooser         | Good            | Shows only the desks verified for the account. Student credential offers Kid + Parent.  |
| 58  | Terms                | Good            | 5 policy sections, 572 words.                                                           |
| 59  | Privacy              | Good            | 4 sections, 390 words.                                                                  |
| 60  | Refund               | Good            | 3 sections, 410 words.                                                                  |

### Trainer desk

| #   | Surface  | Result | Notes                                                                                          |
| --- | -------- | ------ | ---------------------------------------------------------------------------------------------- |
| 09  | Today    | Good   | Next session, plan, payout, attention list. Countdown chip is a hardcoded `42:00` placeholder. |
| 10  | Sessions | Good   | 7-day calendar, 100% / 30% slot rules, UTC grid.                                               |
| 11  | Leave    | Good   | 8-credit balance, December calendar, request form.                                             |
| 12  | Students | Good   | 1:1 register, parent message thread, attendance.                                               |
| 13  | Insights | Good   | Winning index, payout trend, policy notes.                                                     |

### Student desk

| #   | Surface    | Result | Notes                                                                             |
| --- | ---------- | ------ | --------------------------------------------------------------------------------- |
| 14  | Home       | Good   | Next class, attendance, streak, wallet, join + device-check.                      |
| 15  | Recordings | Good   | Mock "continue watching" card; real recordings stay empty until Egress publishes. |
| 16  | Mastery    | Good   | 10-at-a-time, 80/topic, +15% per round, exact contract copy.                      |
| 17  | Reports    | Good   | Trophy/reward report.                                                             |
| 18  | Schedule   | Good   | Wallet + leave request.                                                           |

### Live classroom

| #     | Surface                  | Result | Notes                                                                                                                               |
| ----- | ------------------------ | ------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| 19    | Preflight                | Good   | Camera/mic/connection checks, camera look, presets; Join stays disabled until checks pass.                                          |
| 20    | Classroom / student      | Good   | Shared board, ratio lesson, timer, reactions, hand-up, chat, tools, quiz.                                                           |
| 21    | Classroom / trainer      | Good   | Trainer notes, share-with-kid, reward badge, student control, full whiteboard, quiz.                                                |
| 56    | Shared camera page       | Good   | Both cameras, permissions, device previews, "Open whiteboard".                                                                      |
| 57    | Quiz sheet               | Good   | Real question + options; the student launch control is now disabled until the trainer starts the quiz (fixed 2026-12-02).           |
| 61–62 | Shared board, both roles | Good   | Trainer and child on the same page with identical ink.                                                                              |
| 63–66 | Shared quiz, both roles  | Good   | Live question, reveal, trainer view and completed recap, trainer and child at the same time.                                        |
| 67–68 | Automatic room variant   | Good   | Trainer and child on the same AI-generated weekly design (`Calm Sage`, `sage / rail-right / dots / soft`); both tabs console-clean. |
| 69–70 | Second weekly session    | Good   | Same week, second child session gets the paired design (`Gentle Wheat`, `wheat / rail-left / arcs / crisp`); both roles match.      |

### Parent desk

| #   | Surface         | Result    | Notes                                                                                  |
| --- | --------------- | --------- | -------------------------------------------------------------------------------------- |
| 22  | Inbox           | Good      | Private child ↔ trainer thread, 2000-char limit.                                       |
| 23  | Balance & pack  | Good      | 8 credits, standard/bulk decks, 5/8/10/15% discounts, mock checkout.                   |
| 24  | My child        | **Thin**  | Only name + class. No progress, history or mastery despite the promise on the chooser. |
| 25  | 1-on-1 sessions | **Empty** | Static "Plan for the week" line; no session list and no empty state.                   |
| 26  | Chat rules      | Good      | DLP boundary copy, no contact details.                                                 |
| 27  | Policies        | Sparse    | Only links to pricing/terms/privacy/refund/contact.                                    |

### RM desk

| #   | Surface   | Result | Notes                                                        |
| --- | --------- | ------ | ------------------------------------------------------------ |
| 28  | Dashboard | Good   | Founder-authorised support boundary, counts, pending access. |
| 29  | Trainers  | Good   | Grant access, shared rate, temporary password.               |
| 30  | Students  | Good   | Support families, read-only student view.                    |
| 31  | Penalties | Good   | Founder-only penalty boundary stated.                        |
| 32  | Classes   | Good   | Every class by student enrollment.                           |
| 33  | Payment   | Good   | Read-only daily ledger.                                      |

### Curriculum

| #   | Surface       | Result | Notes                                                                                                  |
| --- | ------------- | ------ | ------------------------------------------------------------------------------------------------------ |
| 34  | Planner agent | Good   | Academic-only designer, alternate ideas, founder-approval boundary.                                    |
| 35  | LMS           | Good   | 60 curricula / 812 grade bands; exact `§§0–14 · §14 last · Quiz 80/10/+15%/80 · Levels 1/2/3.` string. |

### Founder

| #   | Surface                | Result | Notes                                                                |
| --- | ---------------------- | ------ | -------------------------------------------------------------------- |
| 36  | Overview               | Good   | Runtime draft, server draft loaded, all admin sections.              |
| 37  | Class policy           | Good   | Editable pacing/scoring; network floors and payouts locked.          |
| 38  | Mastery                | Good   | Gate thresholds and reteach rules.                                   |
| 39  | Trainer policy         | Good   | Presence/idle/learning windows; pay percentages locked.              |
| 40  | Money                  | Good   | Read-only, every pay value locked.                                   |
| 41  | Announcements          | Good   | Audience targeting, contact/link blocking.                           |
| 42  | Trainer administration | Good   | KYC-gated grants, batches, audit.                                    |
| 43  | Student administration | Good   | Access + data view, family credential note.                          |
| 44  | Manager activity       | Good   | 100 actions recorded in mock; no secrets.                            |
| 45  | Legacy founder desk    | Good   | Same content at `/founder/*`; `/founder-admin/*` is the gated entry. |

### Unified phone app

| #   | Surface         | Result    | Notes                                              |
| --- | --------------- | --------- | -------------------------------------------------- |
| 46  | Home            | Good      | Streak/points/mastery/credits, join on device.     |
| 47  | Attendance      | Good      | Trainer-confirmed streak explanation.              |
| 48  | Mastery         | Good      | Starts a 10-question round; scaled-ratio question. |
| 49  | Recordings      | Good      | Honest "no finished recordings" empty state.       |
| 50  | Study Buddy     | Good      | Photo quota, hint-only boundary.                   |
| 51  | Parent inbox    | Good      | Same private thread.                               |
| 52  | Parent balance  | Good      | Pack pricing and checkout entry.                   |
| 53  | Parent child    | **Leak**  | Shows raw internal id `usr_student_001`.           |
| 54  | Parent sessions | **Empty** | "No reminders right now." — no sessions.           |
| 55  | RM dashboard    | Good      | Compact manager summary.                           |

## Auth and RBAC checks (real HTTP)

| Check                                                        | Result                                                                 |
| ------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Signed-out `/founder-admin/overview`                         | Redirect → `/login.html?role=founder&next=%2Ffounder-admin%2Foverview` |
| Signed-out `/student/home`                                   | Redirect → `/login.html?role=student&next=%2Fstudent%2Fhome`           |
| Student token → `/api/trainer/dashboard`                     | `403 FORBIDDEN`                                                        |
| Student / trainer / RM → `/api/admin/settings`               | `403 FORBIDDEN`                                                        |
| Founder → `/api/admin/settings`                              | `200`, runtime draft                                                   |
| No token → `/api/trainer/dashboard`                          | `401 UNAUTHORIZED`                                                     |
| Student token → `POST /api/trainer/sessions/:id/quiz/launch` | `403 FORBIDDEN`                                                        |
| Student token → `POST /api/auth/view { role: 'parent' }`     | `400 INVALID_VIEW`                                                     |

## Shared board + shared quiz — concurrent verification (2026-12-02 addendum)

Run: `DATABASE_MODE=mock`, server on `http://127.0.0.1:4014`, trainer and student open in two tabs at the same time on `ses_math_001`. Every check below used the real UI controls and real HTTP; the browser console stayed clean (0 errors) in both tabs.

### Shared whiteboard

| Check                     | Result                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Trainer shares the board  | Child moves to `board-shared` and `MathifyFullBoard.isSharing()` is `true`.                                                          |
| Live ink on page 1        | Trainer canvas ink pixels `2072`; child canvas `2021`; server page has `strokes: 1`.                                                 |
| New page                  | Indicator `Page 2 of 2`; child follows to the new page id automatically.                                                             |
| Page clear                | Trainer and child both read `alpha: 0`; a full child reload still reads `alpha: 0` (erase delta persisted).                          |
| Back to page 1            | New previous/next controls: trainer `1903` ink pixels, child `1880`; `PATCH /whiteboard/current-page` `200`; console clean.          |
| Reload on a non-last page | Trainer pages back to page 1, then both tabs reload: both land on page 1 of 2 with sharing still on. Server `currentPageId` matches. |
| First durable page        | A brand-new session gets a server page before the first stroke, so page 1 ink survives a reload.                                     |

### Shared quiz

| Check                    | Result                                                                                                                                          |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Student launch gate      | Before launch the child's button reads “Trainer starts quiz” and is disabled; no local timer or stage.                                          |
| Trainer launch           | Child enters `Assessment · answering` on the same question (“Which ratio is equivalent to 3 : 5?”) with options A–D.                            |
| Child selection          | Trainer mirror shows “smarty chose A”; server `liveQuizSelection.optionIndex = 0`.                                                              |
| Child submit             | Child: “Answer submitted. Your trainer will reveal feedback.” Options disabled; server phase `awaiting_reveal`.                                 |
| Trainer reveal           | Trainer: “Correct. Both parts were multiplied by 2.” Child: “Correct — well done.” Option A is `is-picked is-correct`; server phase `revealed`. |
| Relaunch                 | Starts a fresh round: `attempts` emptied, phase `answering`, stale mirrored choice cleared.                                                     |
| Trainer reload mid-quiz  | Re-enters `Assessment · revealed` from server state (no fresh launch, no console errors).                                                       |
| Trainer exit             | `POST /quiz/end` `200`; server `quizStatus:"ended"`, `quizPhase:"complete"`; child sees “Quiz complete. Your trainer will share the recap.”     |
| Child relaunch after end | Gate stays disabled; no `/quiz/launch` request; toast “Quiz ended with the class.”                                                              |
| Child reload after end   | Lands on the shared board with the quiz closed, not in the completed quiz stage.                                                                |
| Board after quiz         | Trainer exit closes the quiz and reopens the board; child's “Back to board” returns to the shared board, still on the trainer's page.           |

Screenshots captured during this pass (both tabs, same moment):

- `61-shared-board-trainer-page1.jpeg` — trainer board, page 1 of 2, shared ink.
- `62-shared-board-student-page1.jpeg` — child following the same page and ink.
- `63-shared-quiz-live-student.jpeg` — child answering the live question.
- `64-shared-quiz-revealed-student.jpeg` — child after trainer reveal (A marked correct).
- `65-shared-quiz-revealed-trainer.jpeg` — trainer reveal view with the same question.
- `66-shared-quiz-ended-student.jpeg` — child's completed recap after trainer exit.

### Fixes made during this pass

1. **Student could launch the quiz locally.** The launch control now stays disabled until the server reports `quiz.status === "live"`; the client never opens a quiz on its own.
2. **Reload replayed old quiz events.** Realtime now primes the event cursor at the latest server `seq` before connecting, so a reload cannot replay an old `quiz.launched`/`quiz.ended`. A reloaded student rejoins only a server-live quiz (`resumeStudentQuiz`).
3. **Trainer reload lost a revealed quiz.** Added server-owned resume/rehydrate (`resumeTrainerQuiz`, silent reveal restore).
4. **Stale mirrored choice on relaunch.** A trainer relaunch now clears transient `liveQuizSelection` as well as attempts/reveals.
5. **Multi-page board had no way back.** Added previous/next page controls, a server-relayed `whiteboard.page.focused` event, and reload restore of the server-owned focused page. Before this fix page 1 became unreachable after adding page 2.
6. **Ended quiz could still be relaunched by the child.** Guarded by server state and the end event; the completed recap stage stays visible.
7. **Shared board covered the quiz for students.** `body.board-shared .stage { display: none }` hid the quiz stage as well as the planner, so a student in a live quiz saw a zero-size, transparent stage over the whiteboard. `body.quiz-live .full-board` is now hidden and the quiz stage is re-shown; the board stays mounted underneath and returns untouched on exit.

### Remaining gaps (not verified / deliberately open)

- Board paging is previous/next only (no page thumbnails). The focused page is restored from the last 200 session events, so a server restart or a very long stroke burst falls back to the newest page.
- Live Supabase quiz answer/reveal is still blocked on `server/migrations/0014_quiz_attempt_concept_id.sql` (reviewed, not applied).
- The model cannot read screenshot pixels; visual review above is DOM/canvas-pixel/DOM-event evidence, not human visual judgement.

## Automatic room variants — verification (2026-12-03 addendum)

The classroom now picks **two room designs for each ISO week** and alternates a child's sessions between them. This runs automatically on the normal session-state request: there is no button, query parameter or manual trigger. Permissions, labels, controls, pay, identity, quiz, co-pilot and privacy behaviour are unchanged; only the paper tint, rail side, background motif and corner radius move.

### How the variant is chosen

| Step             | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Weekly pair      | `roomVariantService` stores `week:<ISO-week>` in `mathify_records` with exactly two designs. Every child that week can only see those two, so a trainer sees at most two styles regardless of how many children they teach.                                                                                                                                                                                                                                                                                                                                             |
| Child's slot     | The child's own sessions for that week are sorted by start/schedule time: session 1 → design A, session 2 → design B, session 3 → A again. The slot is stored per session, so a reload or a changed session list cannot swap it.                                                                                                                                                                                                                                                                                                                                        |
| Both roles       | `toSessionState()` resolves once and sends the same `roomVariant` to trainer and child.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| AI generation    | When at least one provider key is configured, the first session of the week generates the pair through the existing chain (freelm → Gemini → Groq → Cloudflare), including in local/mock mode. A `forceProviders` flag lets the configured Gemini/Groq/freelm stages run outside production; the deterministic test runner sets `ROOM_VARIANT_AI=off`. The prompt asks for enum values only and adds a random nonce plus last week's names to avoid repeats. The answer is validated against the allowlist before use, so it cannot inject CSS, HTML or free-form text. |
| AI failure       | Any error, timeout (5 s cap) or invalid answer falls back to the curated set. If no key is configured, the curated set is used directly.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Fallback options | Six contrast-checked designs: Studio (paper/grid/right/soft), Blue Note (mist/rules/left/crisp), Garden (sage/dots/right/soft), Sandbox (sand/arcs/left/crisp), Lilac (lilac/arcs/right/soft), Sunlit (wheat/grid/left/crisp). Four weekly pairs rotate so adjacent weeks do not repeat.                                                                                                                                                                                                                                                                                |

### Live checks (real HTTP + real browser tabs)

Run: `DATABASE_MODE=mock`, server on `http://127.0.0.1:4014` with the provider keys already in `server/.env`; room AI enabled. Trainer and child signed in through real credentials.

| Check               | Result                                                                                                                                                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI generation       | The first weekly request was answered by the configured **freelm** stage and produced a valid pair; the server did not fall back. Week 48 slot 0 became `Calm Sage` (`sage / rail-right / dots / soft`).                                                      |
| Non-repetition      | Week 49 was generated on a later request and produced `Quiet Mist` (`mist / rail-right / dots / soft`) and `Gentle Wheat` (`wheat / rail-left / arcs / crisp`). Week 48 and week 49 names/palettes differ, so the previous-week hint and nonce did their job. |
| Session alternation | `ses_math_002` (first week-49 session) → slot 0 `Quiet Mist`; `ses_math_003` (second week-49 session) → slot 1 `Gentle Wheat`.                                                                                                                                |
| Both roles          | For each session the trainer and child received the identical variant id and enums.                                                                                                                                                                           |
| Reload              | A second trainer state fetch returned the same id; the stored per-session record wins over a changed session list.                                                                                                                                            |
| Client apply        | Slot 0: `data-room-palette=sage`, `data-room-layout=rail-right`, `data-room-motif=dots`, `data-room-radius=soft`; `--paper` computed to `#f2f7f1` and `.top` used the sage tint. Slot 1: `wheat / rail-left / arcs / crisp`; `--paper` computed to `#fbf6e8`. |
| Console             | Zero errors in trainer and child tabs for both designs.                                                                                                                                                                                                       |
| Privacy             | `roomVariant` contains only enums, week, slot, id and sanitized name; no URL, markup or `data:` payload. Student state still has no `trainerNotes`, `"answerKey"`, `payGate`, and `payoutRequirement` stays `null`.                                           |
| Tests               | `server/tests/roomVariants.test.js`: **45 assertions passed**. Full suite: **All 75 suites passed** with `MATHIFY_TEST=1` and `ROOM_VARIANT_AI=off`. ESLint clean on the server files touched.                                                                |

Screenshots: `67-room-variant-ai-trainer.jpeg`, `68-room-variant-ai-student.jpeg` (week 48, slot 0, sage); `69-room-variant-ai-slot1-trainer.jpeg`, `70-room-variant-ai-slot1-student.jpeg` (week 49, slot 1, wheat).

### Remaining gaps for this feature

- The browser viewport in this pass was ~1000 px, below the 1241 px breakpoint where the rail is visible, so **the `rail-left` placement itself was not visually exercised**. The slot-1 DOM attributes and palette were verified, and `.side` correctly computed `display: contents` at that width. The unit test asserts the wide-screen rule; the swap is deliberately scoped to `min-width: 1241px` because the sidebar is hidden below that.
- The live AI call reached **freelm** first and succeeded, so the live path through Gemini, Groq and Cloudflare was not individually exercised this pass. Those stages are covered by the stubbed provider-chain tests, and the fallback path is covered by the room-variant tests.
- The weekly pair is global for the product, not per child. That is what caps a trainer at two styles; if per-child pairs are ever wanted, the trainer cap needs a separate rule.

## Prioritised findings

### High

1. **CI is red on dependency audit.** `.github/workflows/ci.yml` runs `npm audit --audit-level=moderate`; `server` currently reports `cross-spawn 7.0.6` (critical, command injection on Windows). `npm audit fix --dry-run` bumps it to `7.1.2`. This is a dev-toolchain dependency (c8/eslint/lint-staged), but the pipeline still fails as written.
2. **Student could open and "launch" the quiz locally before the trainer did — fixed 2026-12-02.** `#quizLaunch` now stays disabled for students until the server reports the quiz live, and a reload only rejoins a server-live quiz. The student API still returns prompts/options while the quiz is `status: "ready"`; withholding them until launch remains an open data-minimisation decision if assessment integrity requires it.
3. **Family credential can open the parent desk.** The student demo account and parent demo account are the same credential; `login.html?role=parent` works, and the chooser offers "Parent app". That means the private parent ↔ trainer chat and billing view are reachable by anyone holding the child's login. This is documented as "one family sign-in", but it needs a deliberate gate (parent PIN / separate credential) if the parent thread is meant to be parent-only.

### Medium

4. **Parent app is thinner than its own promise.** The chooser says "Child progress, class history, guidance and policies". "My child" shows only name/class; "1-on-1 sessions" is a static heading with no list (`parent/index.html:208-209`); "Policies" is only footer links.
5. **Dev copy on the public pricing page.** `pricing.html:9` and `:52` say "Mock checkout adds sessions to your child's balance straight away." With Razorpay keys empty this is the only checkout, but it should not be public production copy.
6. **Dead WhatsApp CTA.** `contact.html` renders `<a id="whatsappConfirm">` with no `href`; the landing success state uses the same pattern. When WhatsApp is unconfigured the button does nothing.
7. **Docs drift.** `README.md:38` says 65 suites (runner has 73); `README.md:40` says eight migrations through `0009` (there are 13 through `0014`). `REVIEW_NOTES.md` still says 65/65.
8. **Raw internal id shown to parent.** `unified/shell.js:763` prints `usr_student_001` as "Linked learner".
9. **Quiz prompts/options returned to students pre-launch** (see #2) — a data-minimisation issue even if the UI is fixed.

### Low

10. Trainer "NEXT SESSION STARTS IN 42:00" is a hardcoded placeholder (`trainer/app.js:191-198`) that decrements locally until a session switches it to `SOON` / `LIVE NOW`. Compute it from the server start time.
11. Five ESLint warnings only: `mock.js` unused `findPlannerItem`, `sessions.js` `observerWasActive`, `trainer.js` `cloudflareService`, `chatAssistantService` `STUDENT_SYSTEM`/`TRAINER_SYSTEM`, `chatWorkerService` `config`.
12. Dev page badge says "Trainer dashboard / Start class" on every trainer section because the path check precedes section detection.
13. Multiple `h1`s per dashboard (shell heading + section heading). Lighthouse still reports 0.96 accessibility on landing/classroom, 1.0 on parent balance.
14. PWA uses stale-while-revalidate; a deploy can serve one stale `connect.js` load. Bump `CACHE` when classroom JS ships.
15. Parent route `/parent/guidance` is titled "Chat rules" and is not in the visible nav; the visible nav item "Chat rules" uses it.
16. Mock fixture dates are fixed at 25 Nov 2026, so the trainer "next session" can look past-dated next to the live December calendar.

## What is solid

- Every surface renders with **zero console errors** and no failed page assets in this pass.
- The **trainer end-to-end join** works: dashboard → preflight → camera page → whiteboard, with the REC clock started.
- The **student end-to-end join** works and lands in the live classroom.
- The classroom is the strongest surface: shared ratio board, tools, timer, reactions, hand-up, chat, quiz, trainer notes, student controls, reward badge, full whiteboard.
- Auth/RBAC is enforced server-side, and signed-out pages redirect to the correct role login with `next`.
- Founder money controls are read-only and locked; the manager audit is append-only in the UI.
- LMS carries the exact curriculum contract and the 1:1-only product rules.
- PWA manifest, icons and service worker all return `200`.
- Demo logins are disabled in production unless `ENABLE_DEMO_LOGINS=true`.

## Suggested next work

1. Run `npm audit fix` in `server` and get CI green (only cross-spawn changes).
2. ~~Gate the student quiz~~ (done 2026-12-02); optionally withhold prompts/options until launch if assessment integrity matters.
3. Decide the family-credential model: separate parent credential or a parent PIN for the parent desk/chat.
4. Wire parent "My child" and "1-on-1 sessions" to real data, or soften the chooser copy until they are done.
5. Clean public copy: remove the mock-checkout sentence and hide/repair the WhatsApp CTA.
6. Refresh `README.md` test/migration counts and `REVIEW_NOTES.md`.
7. Replace the raw `usr_student_001` label and the hardcoded trainer countdown.
