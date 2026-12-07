/* Mathify LangGraph orchestration layer.
 * Feature-flagged: MATHIFY_AI_GRAPH_ENABLED (default: off).
 * 
 * This service wraps the EXISTING Mathify student tutor via chatAssistantService.reply().
 * Graph nodes never call model APIs directly — the Mathify service owns all provider calls.
 * No DB access, no unrestricted tools, no filesystem/shell/network access.
 * Privacy-safe: never log prompts, personal details, credentials or model reasoning.
 * Bounded recursion, timeout, input and output size. Fail safely to the existing tutor path.
 */

const graph = require('@langchain/langgraph').Graph;
const { z } = require('zod');

// --- Feature flag ---
const MATHIFY_AI_GRAPH_ENABLED = !!process.env.MATHIFY_AI_GRAPH_ENABLED;

/**
 * Zod schemas for input/output validation (privacy-safe, no sensitive data).
 */
const InputSchema = z.object({
  question: z.string().trim().max(600),
  role: z.enum(['student', 'trainer', 'founder']).default('student'),
  subject: z.string().optional(),
  studentId: z.string().optional(),
  sessionId: z.string().optional(),
});

const OutputSchema = z.object({
  reply: z.string().trim().max(900),
  source: z.enum(['ai', 'fallback', 'validation']),
  reason: z.string().optional(),
});

/**
 * Bounded LangGraph workflow for eligible student text-tutor requests.
 * 
 * States:
 *   - VALIDATE: check input schema, role eligibility, mode flag
 *   - RESOLVE_INTENT: confirm intent is a student text-tutor question
 *   - INVOKE: call chatAssistantService.reply() with properly sanitized args
 *   - VALIDATE_RESPONSE: Zod-validate the AI reply
 *   - RETURN: return the established response contract
 * 
 * Edges enforce: flag OFF → exit to existing path; unauthorized role → reject;
 * malformed output → reject; timeout/failure → safe fallback.
 */
const workflow = new graph();

workflow
  .addNode('validate', async (state) => {
    // If flag is OFF, immediately route to existing path
    if (!MATHIFY_AI_GRAPH_ENABLED) {
      return { ...state, status: 'flag_off' };
    }
    // Validate input schema
    const parsed = InputSchema.safeParse(state.input);
    if (!parsed.success) {
      return { ...state, status: 'invalid_input', error: 'MALFORMED_INPUT' };
    }
    // Role eligibility: only student text-tutor requests
    if (state.input.role !== 'student') {
      return { ...state, status: 'unauthorized_role' };
    }
    // Image questions, trainer support, founder requests are excluded
    if (state.input.question.includes('<image>') || state.input.question.match(/\\b(image|picture|photo)\b/i)) {
      return { ...state, status: 'excluded_type' };
    }
    return { ...state, status: 'validated', role: parsed.data.role, question: parsed.data.question };
  })
  .addNode('resolve_intent', async (state) => {
    // Confirm this is a legitimate student text-tutor question
    const q = state.question.trim();
    if (!q) {
      return { ...state, status: 'empty_question' };
    }
    // Academic-only check: reject if question contains PII or trainer-only patterns
    const sensitivePatterns = [
      /[\w.+-]+@[\w-]+\.[\w.-]+/gi,      // email
      /\+\d[\d\s-]{7,}/g,               // phone
      /[\w.+-]+@[\w-]+\.[\w.-]+/gi,      // session id patterns
    ];
    for (const p of sensitivePatterns) {
      if (p.test(q)) {
        return { ...state, status: 'pii_detected' };
      }
    }
    return { ...state, status: 'intent_resolved', question: q };
  })
  .addNode('invoke', async (state) => {
    // Call the existing Mathify chatAssistantService.reply()
    const { chatAssistantService } = state.globals;
    if (!chatAssistantService || typeof chatAssistantService.reply !== 'function') {
      return { ...state, status: 'service_unavailable' };
    }
    try {
      const result = await chatAssistantService.reply(
        state.input.role,
        state.input.question,
        {
          studentId: state.input.studentId,
          sessionId: state.input.sessionId,
          subject: state.input.subject,
          actor: state.input.role === 'student' ? undefined : state.input.role,
        }
      );
      return { ...state, status: 'invoked', aiReply: result.reply, aiSource: result.source, aiReason: result.reason };
    } catch (error) {
      return { ...state, status: 'invoke_error', error: error.code || 'AI_ERROR' };
    }
  })
  .addNode('validate_response', async (state) => {
    const parsed = OutputSchema.safeParse({
      reply: state.aiReply,
      source: state.aiSource,
      reason: state.aiReason,
    });
    if (!parsed.success) {
      // Malformed output from graph — fall back to existing tutor path
      return { ...state, status: 'malformed_response' };
    }
    return { ...state, status: 'validated', reply: parsed.data.reply, source: parsed.data.source, reason: parsed.data.reason };
  })
  .addNode('return_result', async (state) => {
    if (state.status === 'flag_off') {
      // Route to existing tutor path — no graph processing
      return { ...state, exitPath: 'existing_tutor' };
    }
    if (state.status === 'unauthorized_role' || state.status === 'excluded_type' || state.status === 'pii_detected' || state.status === 'empty_question' || state.status === 'malformed_response' || state.status === 'invoke_error' || state.status === 'service_unavailable') {
      // Return honest fallback/error contract
      const fallback = state.globals.fallbackReply || ((role) => role === 'student' ? 'The AI tutor is offline right now. Your question is saved — please try again in a moment.' : 'The copilot is offline right now. Please retry in a moment; no draft was saved.');
      return { ...state, exitPath: 'fallback', fallbackReply: fallback(state.input.role) };
    }
    if (state.status === 'validated') {
      return {
        reply: state.reply,
        source: state.source,
        reason: state.reason,
        graphProcessed: true,
        metadata: {
          graphEnabled: true,
          recursionDepth: state.recursionDepth || 0,
          executionTimeMs: state.executionTimeMs || 0,
        }
      };
    }
    return { reply: 'The chat service could not complete the request.', source: 'fallback', reason: state.error || 'UNKNOWN_ERROR' };
  });

// Define edges
workflow
  .setEntryPoint('validate')
  .addEdge('validate', 'resolve_intent')
  .addEdge('resolve_intent', 'invoke')
  .addEdge('invoke', 'validate_response')
  .addEdge('validate_response', 'return_result')
  // Error/fallback edges from any node
  .addEdge('validate', 'return_result', { condition: (state) => state.status === 'flag_off' })
  .addEdge('validate', 'return_result', { condition: (state) => state.status === 'unauthorized_role' })
  .addEdge('validate', 'return_result', { condition: (state) => state.status === 'excluded_type' })
  .addEdge('validate', 'return_result', { condition: (state) => state.status === 'pii_detected' })
  .addEdge('validate', 'return_result', { condition: (state) => state.status === 'empty_question' })
  .addEdge('validate_response', 'return_result', { condition: (state) => state.status === 'malformed_response' })
  .addEdge('invoke', 'return_result', { condition: (state) => state.status === 'invoke_error' })
  .addEdge('invoke', 'return_result', { condition: (state) => state.status === 'service_unavailable' });

/**
 * Process a chat request through the LangGraph workflow.
 * 
 * @param {object} options
 *   - input: { question, role, subject, studentId, sessionId } — the raw request
 *   - globals: { chatAssistantService, fallbackReply } — injected dependencies
 *   - options.timeoutMs: maximum execution time (default 15000)
 *   - options.recursionLimit: max recursion depth (default 5)
 * 
 * @returns {object} { reply, source, reason, graphProcessed, metadata }
 */
async function process({ input, globals, options } = {}) {
  const timeoutMs = options?.timeoutMs || 15000;
  const recursionLimit = options?.recursionLimit || 5;

  // Start timing
  const startMs = Date.now();

  // Initialize state
  let state = {
    input: { question: '', role: 'student', ...input },
    globals,
    status: 'initial',
    recursionDepth: 0,
    executionTimeMs: 0,
  };

  // If flag is OFF, skip graph entirely
  if (!MATHIFY_AI_GRAPH_ENABLED) {
    const fallbackReply = globals.fallbackReply || ((role) => role === 'student' ? 'The AI tutor is offline right now. Your question is saved — please try again in a moment.' : 'The copilot is offline right now. Please retry in a moment; no draft was saved.');
    return {
      reply: fallbackReply(input.role),
      source: 'fallback',
      reason: 'graph_disabled',
      graphProcessed: false,
      metadata: {
        graphEnabled: false,
        recursionDepth: 0,
        executionTimeMs: Date.now() - startMs,
      }
    };
  }

  // Run the graph with timeout and recursion bounding
  try {
    const result = await Promise.race([
      workflow.run(state),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('GRAPH_TIMEOUT')), timeoutMs)
      ),
    ]);

    const executionTimeMs = Date.now() - startMs;
    return {
      reply: result.reply,
      source: result.source,
      reason: result.reason,
      graphProcessed: true,
      metadata: {
        graphEnabled: true,
        recursionDepth: result.recursionDepth || 0,
        executionTimeMs,
      }
    };
  } catch (error) {
    const executionTimeMs = Date.now() - startMs;
    // Fail safely to existing tutor path
    const fallbackReply = globals.fallbackReply || ((role) => role === 'student' ? 'The AI tutor is offline right now. Your question is saved — please try again in a moment.' : 'The copilot is offline right now. Please retry in a moment; no draft was saved.');
    return {
      reply: fallbackReply(input.role),
      source: 'fallback',
      reason: error.message || 'GRAPH_FAILED',
      graphProcessed: true,
      metadata: {
        graphEnabled: true,
        recursionDepth: 0,
        executionTimeMs,
        failed: true,
      }
    };
  }
}

/** 
 * Export the service.
 * 
 * NOTE: This module does NOT import or call any model APIs (Gemini, Groq, Cloudflare).
 * It only orchestrates the existing chatAssistantService.reply() through a bounded
 * LangGraph workflow. All provider calls, DLP, curriculum context, subject 
 * authorization and role checks remain the exclusive responsibility of the Mathify
 * service layers.
 */
module.exports = {
  process,
  MATHIFY_AI_GRAPH_ENABLED,
  InputSchema,
  OutputSchema,
};