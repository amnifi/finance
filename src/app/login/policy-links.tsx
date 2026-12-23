import { PRIVACY_URL, TERMS_URL } from "@/lib/policies";

const LINKS = [
  { label: "Terms", href: TERMS_URL },
  { label: "Privacy", href: PRIVACY_URL },
].filter((link) => link.href);

/** Terms and privacy links under the sign-in and sign-up cards, when set. */
export function PolicyLinks() {
  if (LINKS.length === 0) return null;
  return (
    <nav
      aria-label="Policies"
      className="mt-3 flex justify-center gap-3 text-xs text-muted-foreground"
    >
      {LINKS.map(({ label, href }) => (
        <a
          key={label}
          href={href}
          className="inline-flex min-h-11 items-center underline-offset-4 hover:text-foreground hover:underline"
        >
          {label}
        </a>
      ))}
    </nav>
  );
}
