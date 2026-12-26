import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const extractCandidateText = (json) => {
  const parts = json?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) {
    return '';
  }
  return parts
    .map((p) => (typeof p?.text === 'string' ? p.text : ''))
    .join('')
    .trim();
};

/**
 * Calls the Gemini REST API with a strict AbortController timeout.
 * Never logs or exposes API keys. Accepts an injectable `fetchImpl` for tests.
 */
export const generateWithGemini = async (
  { systemInstruction, userPrompt, temperature = 0.2, maxOutputTokens = 256, responseMimeType },
  {
    apiKey = env.geminiApiKey,
    model = env.geminiModel,
    timeoutMs = env.aiTimeoutMs,
    fetchImpl = fetch,
  } = {}
) => {
  if (!apiKey) {
    throw new AppError(
      'AI service is not configured on the server',
      503,
      'AI_UNAVAILABLE'
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
  const generationConfig = {
    temperature,
    maxOutputTokens,
  };
  if (responseMimeType) {
    generationConfig.responseMimeType = responseMimeType;
  }

  const payload = {
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig,
  };
  if (systemInstruction) {
    payload.systemInstruction = { parts: [{ text: systemInstruction }] };
  }

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new AppError(
        `AI provider returned HTTP ${response.status}`,
        503,
        'AI_PROVIDER_ERROR'
      );
    }

    const data = await response.json();
    const text = extractCandidateText(data);
    if (!text) {
      throw new AppError('AI provider returned an empty response', 503, 'AI_EMPTY_RESPONSE');
    }

    return text;
  } catch (err) {
    if (err?.isOperational) {
      throw err;
    }
    if (err?.name === 'AbortError') {
      throw new AppError('AI provider request timed out', 504, 'AI_TIMEOUT');
    }
    throw new AppError('AI provider is temporarily unavailable', 503, 'AI_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Moderates a fan chat message via Gemini.
 * Returns `{ allowed: boolean, reason: string }`.
 * Fails safely by throwing an AppError when the provider is unavailable/times out.
 */
export const moderateChatMessage = async (text, options = {}) => {
  const raw = await generateWithGemini(
    {
      systemInstruction:
        'You are a strict chat moderator for a live cricket fan app. ' +
        'Reject hate speech, slurs, harassment, threats, explicit sexual content, self-harm encouragement, or severe spam/scams. ' +
        'Allow normal cricket banter, excitement, cheering, and polite criticism. ' +
        'Respond strictly as JSON: {"allowed": true|false, "reason": "short reason"}.',
      userPrompt: `Moderate this fan chat message:\n"""${text}"""`,
      temperature: 0,
      maxOutputTokens: 100,
      responseMimeType: 'application/json',
    },
    options
  );

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AppError('AI moderation returned an invalid response', 503, 'AI_PROVIDER_ERROR');
  }

  if (typeof parsed?.allowed !== 'boolean') {
    throw new AppError('AI moderation response missing decision', 503, 'AI_PROVIDER_ERROR');
  }

  return {
    allowed: parsed.allowed,
    reason:
      typeof parsed.reason === 'string' && parsed.reason.trim()
        ? parsed.reason.trim().slice(0, 160)
        : parsed.allowed
          ? 'OK'
          : 'Message violates community guidelines',
  };
};

/**
 * Generates ONE short live commentary line grounded strictly in the persisted ball.
 */
export const generateBallCommentary = async (ball, scoreboard, options = {}) => {
  const facts = {
    match: `${scoreboard.teamA} vs ${scoreboard.teamB}`,
    innings: ball.innings,
    overBall: `${ball.over}.${ball.ball}`,
    batsman: ball.batsman,
    bowler: ball.bowler,
    runsBat: ball.runsBat,
    extras: ball.extras,
    extrasType: ball.extrasType,
    totalRuns: ball.totalRuns,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    playerOut: ball.playerOut,
    isLegal: ball.isLegal,
    currentScore: `${scoreboard.score}/${scoreboard.wickets}`,
    overs: scoreboard.overs,
  };

  const text = await generateWithGemini(
    {
      systemInstruction:
        'You are a concise live cricket commentator. Write EXACTLY ONE short, exciting commentary sentence (max 22 words). ' +
        'Use ONLY the provided delivery facts. Never invent career stats, pitch reports, crowd reactions, or unprovided events.',
      userPrompt: `Persisted delivery JSON:\n${JSON.stringify(facts)}`,
      temperature: 0.4,
      maxOutputTokens: 80,
    },
    options
  );

  return text.replace(/\s+/g, ' ').trim();
};

/**
 * Answers a user's question strictly from persisted PostgreSQL match facts.
 */
export const answerMatchQuestion = async (question, matchContext, options = {}) => {
  return generateWithGemini(
    {
      systemInstruction:
        'You are the KrikBuzz Live match assistant. Answer concisely using ONLY the JSON match data provided. ' +
        'NEVER invent scores, player career statistics, match history, or events not present in the JSON. ' +
        'If the provided database data does not contain enough information to answer accurately, explicitly state that the match data does not have that information.',
      userPrompt: `Match data (from PostgreSQL):\n${JSON.stringify(matchContext)}\n\nQuestion: ${question}`,
      temperature: 0.1,
      maxOutputTokens: 250,
    },
    options
  );
};

/**
 * Generates an innings summary with exactly 3 factual bullet highlights from persisted data.
 */
export const generateInningsSummary = async (inningsContext, options = {}) => {
  return generateWithGemini(
    {
      systemInstruction:
        'You are a factual cricket analyst. Write EXACTLY 3 concise bullet-point highlights summarizing the innings using ONLY the provided JSON data. ' +
        'Do not fabricate statistics, venues, toss results, or unprovided events.',
      userPrompt: `Persisted innings data:\n${JSON.stringify(inningsContext)}`,
      temperature: 0.2,
      maxOutputTokens: 220,
    },
    options
  );
};
