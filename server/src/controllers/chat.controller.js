import { env } from '../config/env.js';
import { getChatHistory, postChatMessage } from '../services/chat.service.js';
import { askMatchAssistant, getMatchInningsSummary } from '../services/matchAssistant.service.js';
import {
  validateAskQuestionInput,
  validateChatInput,
  validateChatPagination,
  validateInningsParam,
} from '../validators/chat.validator.js';
import { validateMatchId } from '../validators/match.validator.js';

let chatEventEmitter = null;
let chatModeratorOverride = null;
let askAnswerOverride = null;

export const setChatEventEmitter = (emitterFn) => {
  chatEventEmitter = typeof emitterFn === 'function' ? emitterFn : null;
};

// Test hooks (production leaves these null and uses real Gemini integration)
export const setChatModeratorOverride = (fn) => {
  chatModeratorOverride = typeof fn === 'function' ? fn : null;
};

export const setAskAnswerOverride = (fn) => {
  askAnswerOverride = typeof fn === 'function' ? fn : null;
};

export const createChatMessage = async (req, res) => {
  const matchId = validateMatchId(req.params.id);
  const { text } = validateChatInput(req.body);

  const message = await postChatMessage(
    {
      matchId,
      userId: req.user.id,
      text,
    },
    chatModeratorOverride ? { moderator: chatModeratorOverride } : undefined
  );

  if (chatEventEmitter) {
    queueMicrotask(() => {
      try {
        chatEventEmitter(message);
      } catch (err) {
        console.error('[CHAT] Failed to emit chat:message:', err?.message || err);
      }
    });
  }

  return res.status(201).json({ message });
};

export const listChatMessages = async (req, res) => {
  const matchId = validateMatchId(req.params.id);
  const { limit, before } = validateChatPagination(req.query);
  const result = await getChatHistory(matchId, { limit, before });
  return res.status(200).json(result);
};

export const askMatch = async (req, res) => {
  const matchId = validateMatchId(req.params.id);
  const { question } = validateAskQuestionInput(req.body);

  const result = await askMatchAssistant(matchId, question, {
    maxOvers: env.matchMaxOvers,
    ...(askAnswerOverride ? { answerFn: askAnswerOverride } : {}),
  });

  return res.status(200).json(result);
};

export const getInningsSummary = async (req, res) => {
  const matchId = validateMatchId(req.params.id);
  const innings = validateInningsParam(req.params.innings);

  const result = await getMatchInningsSummary(matchId, innings, {
    maxOvers: env.matchMaxOvers,
  });

  return res.status(200).json(result);
};
