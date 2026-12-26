import { io } from 'socket.io-client';
import { API_BASE_URL } from './api.js';

export const createMatchSocket = () =>
  io(API_BASE_URL, {
    transports: ['websocket', 'polling'],
    autoConnect: false,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
  });
