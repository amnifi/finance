import { siteSettings } from "@/lib/site-settings";

/** Terms and privacy links under the sign-in and sign-up cards, when set. */
export async function PolicyLinks() {
  const { termsUrl, privacyUrl } = await siteSettings();
  if (!termsUrl && !privacyUrl) return null;
  const links = [
    { label: "Terms", href: termsUrl },
    { label: "Privacy", href: privacyUrl },
  ];
  return (
    <nav
      aria-label="Policies"
      className="mt-3 flex justify-center gap-3 text-xs text-muted-foreground"
    >
      {links.map(({ label, href }) =>
        href ? (
          <a
            key={label}
            href={href}
            className="inline-flex min-h-11 items-center underline-offset-4 hover:text-foreground hover:underline"
          >
            {label}
          </a>
        ) : null,
      )}
    </nav>
  );
}
