import { Bot, type LucideIcon, Mail, Wallet } from "lucide-react";
import { FinanceLogo } from "@/components/hub/logo";
import { ThemeToggle } from "@/components/theme-toggle";

const FEATURES: {
  icon: LucideIcon;
  title: string;
  description: string;
}[] = [
  {
    icon: Wallet,
    title: "Accounts and cycles",
    description:
      "Banks, cards, deposits and loans, with budgets and a monthly settlement for each pay cycle.",
  },
  {
    icon: Mail,
    title: "Imported from your inbox",
    description:
      "Kept current from the alert emails your bank already sends, each number traced to its mail.",
  },
  {
    icon: Bot,
    title: "Assistant and MCP",
    description:
      "Everything you can do here, an assistant can do too, after you approve it.",
  },
];

/** The signed-out two-panel layout shared by /login and /signup: the brand
 * panel (stacked on top on a phone) and a card holding the form. */
export function AuthShell({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-1 flex-col bg-background lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="flex flex-col gap-8 bg-hero p-6 text-hero-foreground sm:p-10 lg:justify-between lg:p-14">
        <FinanceLogo size={34} textClassName="text-hero-foreground" />

        <div className="space-y-4">
          <h1 className="text-[clamp(2rem,6vw,3rem)] leading-[1.05] font-extrabold tracking-tight text-balance">
            One secure place for your money.
          </h1>
          <p className="max-w-md text-sm leading-relaxed text-pretty text-hero-muted sm:text-base">
            Track every account and card, settle the month's bills, and let your
            bank's own emails keep it all up to date.
          </p>
        </div>

        <ul className="hidden max-w-md flex-col gap-4 md:flex">
          {FEATURES.map((feature) => (
            <li key={feature.title} className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-foreground">
                <feature.icon className="size-5" />
              </span>
              <div className="space-y-0.5">
                <h2 className="text-sm font-semibold text-balance">
                  {feature.title}
                </h2>
                <p className="text-xs leading-relaxed text-pretty text-hero-muted">
                  {feature.description}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </aside>

      <main className="relative flex flex-1 items-center justify-center px-4 py-10 sm:px-8">
        <div className="absolute top-4 right-4">
          <ThemeToggle />
        </div>
        <section
          aria-label={label}
          className="w-full max-w-md rounded-2xl bg-card p-6 shadow-lift sm:p-8"
        >
          {children}
        </section>
      </main>
    </div>
  );
}
