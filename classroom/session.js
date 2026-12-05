/* ==========================================================
   Mathify Classroom — Session Script
   Handles quiz progression, teaching mode, and realtime events.
   ========================================================== */

(function () {
  // ========================================================
   // Session state (persisted per session)
   // ========================================================
  var quizThresholdSelector = $('#thresholdSelector');
  var quizThresholdRadios = $$('input[name="quizThreshold"]', quizThresholdSelector);
  var trainerQuizThreshold = 3; /* default, overridden by selector */
  var teachingMode = 'guide'; /* 'guide' or 'self_teaching', persisted per session */

  /* Hydrate teaching mode from session state on initialization */
  if (session.teachingMode) {
    teachingMode = session.teachingMode;
  }
  updateTeachingModeDisplay();

  var syncQuizLaunchControl = function () {
    var quiz = session.quiz;
    if (!quiz) return;

    var source = quiz && quiz.questions;
    if (!Array.isArray(source) || !source.length) return false;

    /* Guard nullable DOM references before accessing .hidden */
    var quizPassBtn = $('#quizPassBtn');
    var quizRetryBtn = $('#quizRetryBtn');
    var quizConfirmNextBtn = $('#quizConfirmNextBtn');

    if (quizPassBtn) quizPassBtn.hidden = true;
    if (quizRetryBtn) quizRetryBtn.hidden = true;
    if (quizConfirmNextBtn) quizConfirmNextBtn.hidden = true;

    /* Show progression controls when we have topic state */
    var quizProgression = $('#quizProgression');
    var quizTopicState = $('#quizTopicState');
    if (quizProgression && quizTopicState) {
      if (session.activeTopicId && session.topicStates) {
        var topicState = session.topicStates[session.activeTopicId];
        if (topicState) {
          quizTopicState.text(topicState.status || '');
          quizProgression.hidden = false;
        } else {
          quizProgression.hidden = true;
        }
      } else {
        quizProgression.hidden = true;
      }
    }

    /* Topic-passed progression */
    if (quizPassBtn && quizRetryBtn && quizConfirmNextBtn) {
      if (session.quizTopicPassed) {
        quizPassBtn.hidden = false;
      }
      if (session.quizRetryAvailable) {
        quizRetryBtn.hidden = false;
      }
      if (session.quizConfirmNextAvailable) {
        quizConfirmNextBtn.hidden = false;
      }
    }

    /* Real-time update listener for quiz progression */
    if (session.on) {
      session.on('quiz:progress', function (data) {
        if (data && data.topicState) {
          var qps = $('#quizTopicState');
          if (qps) qps.text(data.topicState.status);
          var qp = $('#quizProgression');
          if (qp) qp.hidden = false;
        }
      });
    }
  };

  syncQuizLaunchControl();

  /* ------------------------------------------------------------------
   * Teaching mode toggle
   * ------------------------------------------------------------------ */
  var teachingModeToggle = $('#teachingModeToggle');
  var teachingModeDisplay = $('#teachingModeDisplay');
  var modeChangeTimeout = null;

  if (teachingModeToggle && teachingModeDisplay) {
    teachingModeToggle.on('click', function () {
      /* Cycle between guide and self_teaching */
      teachingMode = teachingMode === 'guide' ? 'self_teaching' : 'guide';
      updateTeachingModeDisplay();

      /* Send mode change to server via apiRequest */
      if (sessionId && hasApiAccess()) {
        clearTimeout(modeChangeTimeout);
        modeChangeTimeout = setTimeout(function () {
          apiRequest('/trainer/sessions/' + encodeURIComponent(sessionId) + '/teaching-mode', {
            method: 'PATCH',
            body: { mode: teachingMode }
          })
          .then(function (data) {
            /* Server responds with updated session state */
            if (data && data.session) {
              syncQuizFromServer(data.session);
            }
          })
          .catch(function (error) {
            console.error('Teaching mode change failed:', error);
          });
        }, 100);
      }
    });

    /* Update display on page load */
    updateTeachingModeDisplay();
  }

  /* ------------------------------------------------------------------
   * Quiz answer submission
   * ------------------------------------------------------------------ */
  router.post('/sessions/:sessionId/quiz/answers', auth.loadSession, async function (req, res, next) {
    /* ... existing code ... */
  });
})();