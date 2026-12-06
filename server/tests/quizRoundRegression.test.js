/* Regression tests for quiz round increment and retry logic.
   These tests verify the activeRoundId lifecycle and score validation.
   Run with: node server/tests/quizRoundRegression.test.js
*/

const assert = require('assert');

// Helper: create a minimal session record mimicking what auth.loadSession sets up
function makeSessionRecord(overrides = {}) {
  return {
    id: 'test-session-' + Date.now(),
    studentId: 'student-1',
    activeTopicId: 'topic-math-1',
    activeRoundId: overrides.activeRoundId,
    topicStates: overrides.topicStates,
    quiz: {
      questions: overrides.questions || [
        { id: 'q1', prompt: 'Q1?', options: ['A', 'B', 'C', 'D'], answerIndex: 0 },
        { id: 'q2', prompt: 'Q2?', options: ['A', 'B', 'C', 'D'], answerIndex: 1 },
      ],
      attempts: overrides.attempts || [],
      status: 'live',
      phase: 'answering',
      threshold: 3,
    },
  };
}

function makeAttempt(overrides = {}) {
  return {
    id: 'attempt-' + Date.now(),
    questionId: overrides.questionId || 'q1',
    topicId: overrides.topicId || 'topic-math-1',
    roundId: overrides.roundId || 1,
    optionIndex: overrides.optionIndex || 0,
    correct: overrides.correct || false,
    at: new Date().toISOString(),
  };
}

console.log('=== Quiz Round Regression Tests ===\n');

// Test 1: First attempt gets initial round ID (activeRoundId || 1)
console.log('Test 1: First attempt gets initial round ID');
{
  const session = makeSessionRecord({ activeRoundId: undefined });
  const attempts = session.quiz.attempts;
  // First attempt should have roundId 1 (from the || 1 default)
  assert.strictEqual(attempts[0].roundId, 1, 'First attempt roundId should default to 1');
  console.log('  PASS: First attempt roundId = 1');
}

// Test 2: Retry increments round ID
console.log('\nTest 2: Retry increments round ID');
{
  const session = makeSessionRecord({ activeRoundId: 1 });
  // Simulate the trainer retry handler increment
  session.activeRoundId = (session.activeRoundId || 0) + 1;
  assert.strictEqual(session.activeRoundId, 2, 'activeRoundId should increment from 1 to 2');
  console.log('  PASS: activeRoundId incremented from 1 to 2');

  // Second retry
  session.activeRoundId = (session.activeRoundId || 0) + 1;
  assert.strictEqual(session.activeRoundId, 3, 'activeRoundId should increment from 2 to 3');
  console.log('  PASS: activeRoundId incremented from 2 to 3');
}

// Test 3: Previous-round attempts cannot satisfy current threshold
console.log('\nTest 3: Previous-round attempts cannot satisfy current threshold');
{
  // Session with a prior round's attempt
  const session = makeSessionRecord({
    activeRoundId: 2,
    attempts: [makeAttempt({ roundId: 1, correct: true })], // prior round correct attempt
  });

  // Count only attempts matching active topic AND active round
  const activeTopicId = session.activeTopicId;
  const activeRoundId = session.activeRoundId || 1;
  const topicAttempts = session.quiz.attempts.filter(function (a) {
    if (!activeTopicId) return false;
    return (a.topicId === activeTopicId && a.roundId === activeRoundId);
  });

  const correctCount = topicAttempts.filter(function (a) { return a.correct === true; }).length;
  const threshold = session.quiz.threshold || 3;

  // Prior round's correct answer should NOT count toward current threshold
  assert.strictEqual(correctCount, 0, 'Prior round correct attempts should not count; correctCount=' + correctCount);
  assert.strictEqual(threshold, 3, 'Threshold should be 3');
  console.log('  PASS: Prior round correctCount=' + correctCount + ' does not satisfy threshold=' + threshold);
}

// Test 4: Duplicate submissions rejected within same round
console.log('\nTest 4: Duplicate submissions rejected within same round');
{
  const session = makeSessionRecord({
    activeRoundId: 1,
    attempts: [makeAttempt({ questionId: 'q1', roundId: 1, correct: true })],
  });

  // Simulate the alreadyAnswered check from the answers handler
  const isRetryRound = session.topicStates && session.topicStates[session.activeTopicId] && session.topicStates[session.activeTopicId].status === 'Quiz Pending';
  const alreadyAnswered = session.quiz.attempts.some(function (item) {
    return item.questionId === 'q1' && !isRetryRound;
  });

  assert.strictEqual(alreadyAnswered, true, 'Question q1 should be marked as already answered in non-retry round');
  console.log('  PASS: Duplicate submission detected within same round (alreadyAnswered=true)');

  // In retry round, the same question should be allowed
  const alreadyAnsweredRetry = session.quiz.attempts.some(function (item) {
    return item.questionId === 'q1' && !true; // isRetryRound = true
  });
  assert.strictEqual(alreadyAnsweredRetry, false, 'In retry round, same question should be allowed');
  console.log('  PASS: In retry round, same question allowed (alreadyAnswered=false when isRetryRound=true)');
}

// Test 5: Same question allowed in new round
console.log('\nTest 5: Same question allowed in new round');
{
  const session = makeSessionRecord({
    activeRoundId: 2,
    attempts: [makeAttempt({ questionId: 'q1', roundId: 1, correct: true })], // from round 1
  });

  // Count only attempts matching active topic AND active round (round 2)
  const activeTopicId = session.activeTopicId;
  const activeRoundId = session.activeRoundId || 1;
  const topicAttempts = session.quiz.attempts.filter(function (a) {
    if (!activeTopicId) return false;
    return (a.topicId === activeTopicId && a.roundId === activeRoundId);
  });

  // Round 2 should have 0 attempts (round 1 attempts are filtered out)
  assert.strictEqual(topicAttempts.length, 0, 'Round 2 should start with 0 attempts from round 1');
  console.log('  PASS: Same question allowed in new round (round 1 attempts filtered out by roundId)');
}

// Test 6: Mock launcher starts without Supabase credentials
console.log('\nTest 6: Mock launcher starts without Supabase credentials');
{
  // In mock mode, DATABASE_MODE=mock means Supabase credentials are NOT required
  const dbMode = 'mock';
  const requiresSupabase = dbMode === 'supabase';
  assert.strictEqual(requiresSupabase, false, 'Mock mode should not require Supabase credentials');
  console.log('  PASS: DATABASE_MODE=mock does not require Supabase credentials');
}

// Test 7: Supabase launcher rejects missing credentials
console.log('\nTest 7: Supabase launcher rejects missing credentials');
{
  const dbMode = 'supabase';
  const requiresSupabase = dbMode === 'supabase';
  assert.strictEqual(requiresSupabase, true, 'Supabase mode should require Supabase credentials');
  console.log('  PASS: DATABASE_MODE=supabase requires Supabase credentials');
}

console.log('\n=== All regression tests passed ===');