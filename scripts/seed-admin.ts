/**
 * Creates a site admin, asking for the email and password in the terminal:
 *
 *   pnpm db:seed:admin
 *
 * The password is typed hidden and asked twice. If the email already has an
 * account, it offers to make that account a site admin and set the new
 * password on it.
 *
 * With no terminal (cron, CI, `docker exec` without `-it`) it reads
 * ADMIN_EMAIL, ADMIN_PASSWORD and ADMIN_NAME from the environment instead.
 */

import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline";
import { eq } from "drizzle-orm";
import { auth } from "../src/lib/auth";
import { closeDb, db } from "../src/lib/db";
import { session, user } from "../src/lib/db/schema/auth";

const DEFAULT_EMAIL = "demo-admin@example.com";
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 128;

function ask(question: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({
      input: stdin,
      output: stdout,
      terminal: true,
    });
    if (hidden) {
      // Print the prompt, then swallow the echo of every key typed after it.
      const write = (rl as unknown as { _writeToOutput: (s: string) => void })
        ._writeToOutput;
      (
        rl as unknown as { _writeToOutput: (s: string) => void }
      )._writeToOutput = (text: string) => {
        if (text.includes(question)) write.call(rl, question);
        else if (text.includes("\n") || text.includes("\r"))
          write.call(rl, "\n");
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD) {
    return `Use at least ${MIN_PASSWORD} characters.`;
  }
  if (password.length > MAX_PASSWORD) {
    return `Use at most ${MAX_PASSWORD} characters.`;
  }
  return null;
}

const validEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

async function promptInputs() {
  let email = "";
  while (!validEmail(email)) {
    email = (await ask(`Admin email [${DEFAULT_EMAIL}]: `)) || DEFAULT_EMAIL;
    email = email.toLowerCase();
    if (!validEmail(email)) console.log("  That isn't an email address.");
  }
  const name = (await ask("Name [Admin]: ")) || "Admin";

  for (;;) {
    const password = await ask("Password: ", true);
    const problem = passwordProblem(password);
    if (problem) {
      console.log(`  ${problem}`);
      continue;
    }
    if ((await ask("Password again: ", true)) !== password) {
      console.log("  The passwords don't match. Try again.");
      continue;
    }
    return { email, name, password };
  }
}

function envInputs() {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase() ?? "";
  const password = process.env.ADMIN_PASSWORD ?? "";
  const name = process.env.ADMIN_NAME ?? "Admin";
  if (!validEmail(email) || !password) {
    throw new Error(
      "No terminal to ask in: set ADMIN_EMAIL and ADMIN_PASSWORD, or run with a terminal (docker exec -it).",
    );
  }
  const problem = passwordProblem(password);
  if (problem) throw new Error(`ADMIN_PASSWORD: ${problem}`);
  return { email, name, password };
}

async function main() {
  const interactive = Boolean(stdin.isTTY && stdout.isTTY);
  const { email, name, password } = interactive
    ? await promptInputs()
    : envInputs();

  const [existing] = await db
    .select({ id: user.id, role: user.role })
    .from(user)
    .where(eq(user.email, email));

  if (!existing) {
    await auth.api.createUser({
      body: {
        email,
        password,
        name,
        role: "admin",
        data: { emailVerified: true },
      },
    });
    console.log(`Site admin created: ${email}`);
    return;
  }

  const isAdmin = existing.role?.split(",").includes("admin") ?? false;
  const question = isAdmin
    ? `${email} is already a site admin. Set the new password on it? [y/N] `
    : `${email} already has an account. Make it a site admin and set the new password? [y/N] `;
  const yes = interactive
    ? /^y(es)?$/i.test(await ask(question))
    : process.env.ADMIN_UPDATE_EXISTING === "1";
  if (!yes) {
    console.log(
      interactive
        ? "Left unchanged."
        : `${email} already exists; left unchanged (set ADMIN_UPDATE_EXISTING=1 to update it).`,
    );
    return;
  }

  const ctx = await auth.$context;
  await ctx.internalAdapter.updatePassword(
    existing.id,
    await ctx.password.hash(password),
  );
  await db
    .update(user)
    .set({
      role: "admin",
      emailVerified: true,
      banned: false,
      updatedAt: new Date(),
    })
    .where(eq(user.id, existing.id));
  // Sessions opened with the old password end with it.
  await db.delete(session).where(eq(session.userId, existing.id));
  console.log(`Site admin updated: ${email}`);
}

main()
  .then(async () => {
    await closeDb();
    process.exit(0);
  })
  .catch(async (error) => {
    console.error(error instanceof Error ? error.message : error);
    await closeDb().catch(() => {});
    process.exit(1);
  });
