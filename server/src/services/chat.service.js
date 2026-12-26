import { prisma } from '../config/prisma.js';
import { ModerationStatus } from '../generated/prisma/enums.ts';
import { AppError } from '../utils/AppError.js';
import { moderateChatMessage } from './ai.service.js';

const CHAT_MESSAGE_SELECT = Object.freeze({
  id: true,
  matchId: true,
  userId: true,
  text: true,
  moderationStatus: true,
  createdAt: true,
  user: {
    select: {
      id: true,
      name: true,
    },
  },
});

const formatChatMessage = (record) => ({
  id: record.id,
  matchId: record.matchId,
  userId: record.userId,
  senderName: record.user?.name ?? 'Fan',
  text: record.text,
  createdAt: record.createdAt,
});

/**
 * Moderates via AI, persists accepted message to PostgreSQL, and returns safe DTO.
 * Never persists or exposes rejected messages; fails safely when AI moderation is unavailable.
 */
export const postChatMessage = async (
  { matchId, userId, text },
  { moderator = moderateChatMessage } = {}
) => {
  const matchExists = await prisma.match.findUnique({
    where: { id: matchId },
    select: { id: true },
  });

  if (!matchExists) {
    throw new AppError(`Match not found: ${matchId}`, 404, 'MATCH_NOT_FOUND');
  }

  const decision = await moderator(text);
  if (!decision?.allowed) {
    throw new AppError(
      decision?.reason || 'Message rejected by moderation',
      422,
      'CHAT_MODERATED'
    );
  }

  const created = await prisma.chatMessage.create({
    data: {
      matchId,
      userId,
      text,
      moderationStatus: ModerationStatus.VISIBLE,
    },
    select: CHAT_MESSAGE_SELECT,
  });

  return formatChatMessage(created);
};

/**
 * Returns paginated visible chat history in stable chronological order (oldest -> newest within page).
 * Supports `before` ISO cursor to fetch older messages cleanly.
 */
export const getChatHistory = async (matchId, { limit = 50, before } = {}) => {
  const matchExists = await prisma.match.findUnique({
    where: { id: matchId },
    select: { id: true },
  });

  if (!matchExists) {
    throw new AppError(`Match not found: ${matchId}`, 404, 'MATCH_NOT_FOUND');
  }

  const where = {
    matchId,
    moderationStatus: ModerationStatus.VISIBLE,
    ...(before ? { createdAt: { lt: before } } : {}),
  };

  // Query newest-first for efficient cursor slicing, then reverse to chronological order
  const rows = await prisma.chatMessage.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
    select: CHAT_MESSAGE_SELECT,
  });

  const messages = rows.reverse().map(formatChatMessage);
  const nextCursor =
    rows.length === limit ? messages[0]?.createdAt?.toISOString() ?? null : null;

  return { messages, nextCursor };
};
