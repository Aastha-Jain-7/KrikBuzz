import { prisma } from '../config/prisma.js';
import { Role } from '../generated/prisma/enums.ts';
import { AppError } from '../utils/AppError.js';
import { signAccessToken } from '../utils/jwt.js';
import { hashPassword, verifyPassword } from '../utils/password.js';

const SAFE_USER_SELECT = Object.freeze({
  id: true,
  name: true,
  email: true,
  role: true,
});

const INVALID_CREDENTIALS_ERROR = () =>
  new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');

export const signupUser = async ({ name, email, password }) => {
  const passwordHash = await hashPassword(password);

  try {
    const user = await prisma.user.create({
      data: {
        name,
        email,
        password: passwordHash,
        // Public signup ALWAYS assigns FAN; privilege escalation via payload is impossible
        role: Role.FAN,
      },
      select: SAFE_USER_SELECT,
    });

    const token = signAccessToken(user);
    return { token, user };
  } catch (err) {
    if (err?.code === 'P2002') {
      throw new AppError('An account with this email already exists', 409, 'EMAIL_ALREADY_EXISTS');
    }
    throw err;
  }
};

export const loginUser = async ({ email, password }) => {
  const userRecord = await prisma.user.findUnique({
    where: { email },
    select: {
      ...SAFE_USER_SELECT,
      password: true,
    },
  });

  const isValidPassword = await verifyPassword(password, userRecord?.password);
  if (!userRecord || !isValidPassword) {
    throw INVALID_CREDENTIALS_ERROR();
  }

  const user = {
    id: userRecord.id,
    name: userRecord.name,
    email: userRecord.email,
    role: userRecord.role,
  };

  const token = signAccessToken(user);
  return { token, user };
};

export const findSafeUserById = (userId) =>
  prisma.user.findUnique({
    where: { id: userId },
    select: SAFE_USER_SELECT,
  });
