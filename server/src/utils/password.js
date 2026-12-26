import bcrypt from 'bcrypt';
import { env } from '../config/env.js';

// Precomputed dummy hash used on unknown-email logins to reduce timing differences
const DUMMY_BCRYPT_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKcEeO9z0z3y4P2C5u0R7W0Y8x5Z2b8N6m3eC';

export const hashPassword = (plainPassword) => bcrypt.hash(plainPassword, env.bcryptSaltRounds);

export const verifyPassword = async (plainPassword, passwordHash) => {
  const hashToCompare = passwordHash || DUMMY_BCRYPT_HASH;
  const isMatch = await bcrypt.compare(plainPassword, hashToCompare);
  return Boolean(passwordHash) && isMatch;
};
