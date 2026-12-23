import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import { addDefaultCategories } from "@/lib/finance/seed";

/**
 * Adds the default finance categories to one user:
 *
 *   pnpm db:seed:categories [email]
 *
 * The email defaults to ADMIN_EMAIL. Categories already present are kept, so
 * it is safe to run again.
 */
async function seedCategories() {
  const email = process.argv[2] ?? process.env.ADMIN_EMAIL;
  if (!email) {
    throw new Error("Pass an email, or set ADMIN_EMAIL in the environment");
  }

  const [owner] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, email));
  if (!owner) throw new Error(`No user with email ${email}`);

  const added = await addDefaultCategories(owner.id);
  console.log(
    added > 0
      ? `Added ${added} categories for ${email}`
      : `${email} already has every default category`,
  );
}

seedCategories()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
