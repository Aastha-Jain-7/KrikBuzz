import readline from 'node:readline';
import { connectDatabase, disconnectDatabase, prisma } from '../config/prisma.js';
import { Role } from '../generated/prisma/enums.ts';
import { hashPassword } from '../utils/password.js';
import { validateSignupInput } from '../validators/auth.validator.js';

const args = new Set(process.argv.slice(2));
const shouldPromote = args.has('--promote');

const promptInput = (question, { hidden = false } = {}) =>
  new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: Boolean(process.stdin.isTTY),
    });

    if (hidden && process.stdin.isTTY) {
      const originalWrite = rl._writeToOutput.bind(rl);
      rl._writeToOutput = (str) => {
        if (str.includes('\n') || str.includes('\r')) {
          originalWrite(str);
        } else {
          originalWrite('*');
        }
      };
    }

    rl.question(question, (answer) => {
      rl.close();
      if (hidden && process.stdin.isTTY) {
        process.stdout.write('\n');
      }
      resolve(answer);
    });
  });

const readAdminCredentials = async () => {
  let name = process.env.ADMIN_NAME;
  let email = process.env.ADMIN_EMAIL;
  let password = process.env.ADMIN_PASSWORD;

  if (!name && process.stdin.isTTY) {
    name = await promptInput('Admin name: ');
  }
  if (!email && process.stdin.isTTY) {
    email = await promptInput('Admin email: ');
  }
  if (!password && process.stdin.isTTY) {
    password = await promptInput('Admin password (hidden): ', { hidden: true });
  }

  if (!name || !email || !password) {
    throw new Error(
      'Missing admin credentials. Provide ADMIN_NAME, ADMIN_EMAIL, and ADMIN_PASSWORD env vars or run in an interactive terminal.'
    );
  }

  return validateSignupInput({ name, email, password });
};

const run = async () => {
  await connectDatabase();
  const { name, email, password } = await readAdminCredentials();

  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, role: true },
  });

  if (existing) {
    if (existing.role === Role.ADMIN) {
      console.log(`[ADMIN] Admin account already exists for ${existing.email}. No changes made.`);
      return;
    }

    if (!shouldPromote) {
      console.error(
        `[ADMIN] Account ${existing.email} already exists with role ${existing.role}. Refusing to overwrite automatically. Re-run with --promote to upgrade it explicitly.`
      );
      process.exitCode = 1;
      return;
    }

    const updated = await prisma.user.update({
      where: { id: existing.id },
      data: { role: Role.ADMIN },
      select: { id: true, email: true, role: true },
    });
    console.log(`[ADMIN] Upgraded existing account ${updated.email} to role ${updated.role}.`);
    return;
  }

  const passwordHash = await hashPassword(password);
  const created = await prisma.user.create({
    data: {
      name,
      email,
      password: passwordHash,
      role: Role.ADMIN,
    },
    select: { id: true, email: true, role: true },
  });

  console.log(`[ADMIN] Created admin account ${created.email} (id: ${created.id}, role: ${created.role}).`);
};

try {
  await run();
} catch (err) {
  console.error('[ADMIN] Provisioning failed:', err?.message || 'Unexpected error');
  process.exitCode = 1;
} finally {
  await disconnectDatabase().catch(() => {});
}
