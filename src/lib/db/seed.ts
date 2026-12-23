import { eq } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";

const MIN_PASSWORD = 8;

async function seedAdmin() {
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  const name = process.env.ADMIN_NAME ?? "Admin";

  if (!email || !password) {
    throw new Error(
      "ADMIN_EMAIL and ADMIN_PASSWORD must be set in the environment",
    );
  }
  if (password.length < MIN_PASSWORD) {
    throw new Error(
      `ADMIN_PASSWORD must be at least ${MIN_PASSWORD} characters`,
    );
  }

  const [existing] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, email));

  if (existing) {
    console.log(`Admin user already exists: ${email}`);
    return;
  }

  await auth.api.createUser({
    body: {
      email,
      password,
      name,
      role: "admin",
      data: { emailVerified: true },
    },
  });

  console.log(`Admin user created: ${email}`);
}

seedAdmin()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
