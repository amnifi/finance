/** One centred column for every Mail page, its tabs and its loading states. */
export default function FinanceMailLayout({
  children,
}: LayoutProps<"/app/finance/mail">) {
  return <div className="mx-auto w-full max-w-3xl">{children}</div>;
}
