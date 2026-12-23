import { Bricolage_Grotesque, Figtree, JetBrains_Mono } from "next/font/google";

// There is a single root layout (src/app/layout.tsx) now, so this only needs
// to be imported once — kept as its own module so `global-error.tsx` (which
// renders its own <html>/<body> and can't inherit from the root layout) can
// reuse the same font variables without re-declaring the font loaders.
export const figtree = Figtree({
  variable: "--font-figtree",
  subsets: ["latin"],
  display: "swap",
});

export const jetbrains = JetBrains_Mono({
  variable: "--font-jetbrains",
  subsets: ["latin"],
  display: "swap",
});

// The Amnifi wordmark face, for the logo lockup only.
export const bricolage = Bricolage_Grotesque({
  variable: "--font-bricolage",
  subsets: ["latin"],
  display: "swap",
});

export const fontVariables = `${figtree.variable} ${jetbrains.variable} ${bricolage.variable}`;
