/* Unified infinite canvas + smart guide contract.
   Static checks only: script order, DOM hooks, public module surfaces, privacy
   boundaries and the trainer-only wrong-answer hand-off. No live server needed. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
let checks = 0;

function ok(value, message) {
  assert.strictEqual(Boolean(value), true, message);
  checks += 1;
}
function equal(actual, expected, message) {
  assert.strictEqual(actual, expected, message);
  checks += 1;
}
function deepEqual(actual, expected, message) {
  assert.deepStrictEqual(actual, expected, message);
  checks += 1;
}
function read(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8');
}
function idCount(html, id) {
  return (html.match(new RegExp('id="' + id + '"', 'g')) || []).length;
}
function section(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notStrictEqual(start, -1, 'missing source section: ' + startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notStrictEqual(end, -1, 'unterminated source section: ' + startMarker);
  return source.slice(start, end + endMarker.length);
}
function methodNames(objectBlock) {
  const names = [];
  const pattern = /^\s*([A-Za-z_$][\w$]*)\s*:/gm;
  let match;
  while ((match = pattern.exec(objectBlock)) !== null) names.push(match[1]);
  return names.sort();
}
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

async function main() {
  const html = read('classroom/index.html');
  const appJs = read('classroom/app.js');
  const sessionJs = read('classroom/session.js');
  const apiJs = read('classroom/api.js');
  const realtimeJs = read('classroom/realtime.js');
  const canvasStoreJs = read('classroom/canvasStore.js');
  const smartGuideJs = read('classroom/smartGuide.js');
  const fullBoardJs = read('shared/fullBoard.js');

  /* ---------------------------------------------------------- script order */
  const apiScript = '<script src="api.js"></script>';
  const storeScript = '<script src="canvasStore.js"></script>';
  const boardScript = '<script src="../shared/fullBoard.js"></script>';
  const guideScript = '<script src="smartGuide.js"></script>';
  ok(
    html.indexOf(apiScript) !== -1 && html.indexOf(storeScript) > html.indexOf(apiScript),
    'canvasStore.js loads after api.js'
  );
  ok(
    html.indexOf(boardScript) !== -1 && html.indexOf(guideScript) > html.indexOf(boardScript),
    'smartGuide.js loads after fullBoard.js'
  );
  ok(
    fs.existsSync(path.join(root, 'classroom', 'canvasStore.js')) &&
      fs.existsSync(path.join(root, 'classroom', 'smartGuide.js')),
    'both new frontend modules are present on disk'
  );

  /* --------------------------------------------------------------- DOM ids */
  [
    'boardNextPage',
    'boardPageIndicator',
    'guideIndexBar',
    'guideNarrative',
    'guidePractice',
  ].forEach(function (id) {
    equal(idCount(html, id), 1, 'exactly one #' + id + ' exists');
  });
  equal(idCount(html, 'shareBoardBtn'), 1, 'one front-desk board share control');
  equal(idCount(html, 'fullBoardShare'), 1, 'one full-board share control');
  equal(
    (html.match(/class="control-row board-share-primary"/g) || []).length,
    1,
    'no duplicate board-share button was added'
  );
  ok(html.indexOf('id="boardShareBtn"') === -1, 'no second boardShareBtn exists');

  /* ------------------------------------------------- exact public surfaces */
  const canvasExport = section(canvasStoreJs, 'window.MathifyCanvasStore = {', '\n  };');
  deepEqual(
    methodNames(canvasExport),
    ['addPage', 'appendStrokes', 'current', 'findPage', 'init', 'pages', 'setCurrent', 'subscribe'],
    'canvasStore exposes exactly its eight public methods'
  );
  const boardExport = section(fullBoardJs, 'window.MathifyFullBoard = {', '\n  };');
  deepEqual(
    methodNames(boardExport),
    [
      'addPage',
      'appendPageStrokes',
      'applyRemotePage',
      'applyRemoteStrokes',
      'currentPageId',
      'hydratePages',
      'isOpen',
      'isSharing',
      'pushQuestion',
      'queueQuestionText',
      'replayPage',
      'showQuestionText',
      'syncSharing',
    ],
    'fullBoard exposes the page methods and preserves question transfer'
  );
  const guideExport = section(smartGuideJs, 'window.MathifySmartGuide = {', '\n  };');
  deepEqual(
    methodNames(guideExport),
    ['completeConcept', 'init', 'onWrongAnswer', 'refresh', 'renderGuide', 'selectConcept'],
    'smartGuide exposes exactly its six public methods'
  );
  [
    'getWhiteboardPages',
    'addWhiteboardPage',
    'appendWhiteboardStrokes',
    'getGuide',
    'setGuideStep',
    'completeGuideStep',
  ].forEach(function (name) {
    ok(
      new RegExp('\\b' + name + ':\\s*function\\s*\\(').test(apiJs),
      'classroomApi exposes ' + name
    );
  });

  /* ---------------------------------------------------------------- events */
  ['mathify:planner-updated', 'mathify:whiteboard-page', 'mathify:whiteboard-strokes'].forEach(
    function (name) {
      ok(
        realtimeJs.indexOf("dispatchCanvasEvent('" + name + "'") !== -1,
        'realtime dispatches ' + name
      );
    }
  );
  ok(
    realtimeJs.indexOf('window.dispatchEvent(new window.CustomEvent(name, { detail: detail }))') !==
      -1,
    'canvas events are real DOM CustomEvents'
  );

  /* ------------------------------------------------ question transfer scope */
  const questionCard = section(fullBoardJs, 'function questionCard(question)', '\n  }');
  const questionTransfer = section(
    fullBoardJs,
    'function showQuestionText(question, control)',
    '\n  }'
  );
  const transferSource = questionCard + questionTransfer;
  const allowedReads = [
    'id',
    'q',
    'text',
    'prompt',
    'stem',
    'image',
    'imageUrl',
    'image_url',
    'imageData',
    'image_data',
    'photo',
    'attachment',
  ];
  const reads = Array.from(
    new Set(
      (transferSource.match(/\bquestion\.([A-Za-z_$][\w$]*)/g) || []).map(function (hit) {
        return hit.split('.')[1];
      })
    )
  ).sort();
  const forbiddenFields =
    'options|answer|answerIndex|correct|hint|explanation|why|notes|misconceptions|narration|trainer|instruction';
  ok(
    reads.length > 0 &&
      reads.every(function (key) {
        return allowedReads.indexOf(key) !== -1;
      }),
    'question transfer reads only stem and image aliases plus id'
  );
  ok(
    reads.indexOf('id') !== -1 && (reads.indexOf('stem') !== -1 || reads.indexOf('q') !== -1),
    'question transfer keeps the question id and stem'
  );
  ok(
    !new RegExp('\\bquestion\\.(' + forbiddenFields + ')\\b', 'i').test(transferSource) &&
      !new RegExp('question\\s*\\[\\s*[\'"](' + forbiddenFields + ')[\'"]', 'i').test(
        transferSource
      ),
    'question transfer never reads keys, options, hints or trainer content'
  );

  /* ------------------------------------------------------ integration hooks */
  const conceptsRenderer = section(
    sessionJs,
    'function renderGuideConcepts(guide, currentConcept, currentQuestionId, progress)',
    '\n  }'
  );
  ok(
    conceptsRenderer.indexOf('window.MathifySmartGuide') !== -1 &&
      conceptsRenderer.indexOf("$('#guideIndexBar')") !== -1,
    'legacy concept list yields to Smart Guide when the index bar exists'
  );
  const initSmartGuide = section(sessionJs, 'function initSmartGuide()', '\n  }');
  ok(
    initSmartGuide.indexOf('!isTrainer') !== -1 &&
      initSmartGuide.indexOf('window.mathifyClassroomApi') !== -1 &&
      initSmartGuide.indexOf('client.getGuide') !== -1 &&
      initSmartGuide.indexOf('smartGuide.init(sessionId)') !== -1,
    'Smart Guide initializes once from the session id for trainer/founder only'
  );
  equal(
    (sessionJs.match(/smartGuide\.init\(sessionId\)/g) || []).length,
    1,
    'Smart Guide init is called at most once'
  );
  const roleReady = section(sessionJs, 'var roleReady = syncViewerRoleFromState()', '\n  });');
  ok(
    roleReady.indexOf('initSmartGuide()') !== -1,
    'Smart Guide init runs after viewer role resolution'
  );

  /* --------------------------------------------------- wrong-answer payload */
  const reveal = section(sessionJs, 'function paintReveal(options)', '\n  }');
  equal(
    (sessionJs.match(/onWrongAnswer\s*\(/g) || []).length,
    1,
    'onWrongAnswer has exactly one browser call site'
  );
  const callStart = reveal.indexOf('onWrongAnswer({');
  ok(callStart !== -1, 'the only onWrongAnswer call is inside paintReveal');
  const guard = reveal.slice(0, callStart);
  ok(
    guard.indexOf('isTrainer') !== -1 &&
      guard.indexOf('quizState.chosen !== null') !== -1 &&
      guard.indexOf('!right') !== -1 &&
      guard.indexOf("typeof window.MathifySmartGuide.onWrongAnswer === 'function'") !== -1,
    'wrong-answer push requires a trainer, a saved choice and a wrong key'
  );
  const payloadStart = reveal.indexOf('{', callStart);
  const payloadEnd = reveal.indexOf('})', payloadStart);
  const payload = reveal.slice(payloadStart + 1, payloadEnd);
  deepEqual(
    (payload.match(/^\s*([A-Za-z_$][\w$]*)\s*:/gm) || []).map(function (line) {
      return line.trim().replace(/:$/, '');
    }),
    ['id', 'stem', 'image'],
    'wrong-answer payload is exactly {id, stem, image}'
  );
  ok(
    payload.indexOf('item.id') !== -1 &&
      payload.indexOf('item.stem || item.q') !== -1 &&
      payload.indexOf('item.image') !== -1,
    'every payload value comes from the current question stem/image fields'
  );
  ok(
    !new RegExp('\\b(' + forbiddenFields + '|studentLabel)\\b', 'i').test(payload),
    'wrong-answer payload carries no answer, key, hint or trainer-only field'
  );

  /* -------------------------------------------------------- read-only hooks */
  const classroomSession = section(appJs, 'window.classroomSession = {', '\n  };');
  ok(
    /smartGuide:\s*function\s*\(\)\s*\{\s*return window\.MathifySmartGuide \|\| null;\s*\}/.test(
      classroomSession
    ) &&
      /canvasStore:\s*function\s*\(\)\s*\{\s*return window\.MathifyCanvasStore \|\| null;\s*\}/.test(
        classroomSession
      ),
    'classroomSession exposes only read-only smartGuide() and canvasStore() hooks'
  );
  const addedHooks = classroomSession.slice(classroomSession.indexOf('smartGuide:'));
  ok(
    !/\b(?:sessionStorage|token|pay|money|clock|permission|role)\b/i.test(addedHooks),
    'diagnostic hooks add no storage, identity, permission or money access'
  );

  /* --------------------------------------------------------- privacy audit */
  [
    ['canvasStore.js', canvasStoreJs],
    ['smartGuide.js', smartGuideJs],
    ['fullBoard.js', fullBoardJs],
  ].forEach(function (entry) {
    const code = stripComments(entry[1]);
    ok(!/sessionStorage/i.test(code), entry[0] + ' never reads sessionStorage');
    ok(
      !/\b(?:JWTs?|tokens?|accessToken|authToken|idToken|bearer|authorization)\b/i.test(code),
      entry[0] + ' never reads auth tokens or JWTs'
    );
    ok(
      !/\b(?:pay|payment|payout|razorpay|invoice|wallet|pricing|price|money|currency|amount)\b/i.test(
        code
      ),
      entry[0] + ' never reads pay or money state'
    );
  });

  console.log('unifiedCanvas: ' + checks + ' assertions passed');
}

main().catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
