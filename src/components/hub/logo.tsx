import { cn } from "@/lib/utils";
import { GLYPH, GLYPH_TRANSFORM, TILE_RX } from "./logo-mark";

/** The Amnifi Finance mark alone. With `label` it is an image with that name;
 * without, it is decoration next to a visible wordmark. */
export function FinanceMark({ size, label }: { size: number; label?: string }) {
  const { dot } = GLYPH;
  const svg = (
    <svg
      viewBox="0 0 32 32"
      width={size}
      height={size}
      className="shrink-0"
      aria-hidden="true"
    >
      <rect width="32" height="32" rx={TILE_RX} className="fill-mark" />
      <g transform={GLYPH_TRANSFORM}>
        <path
          d={GLYPH.stem}
          fill="none"
          strokeWidth={GLYPH.strokeWidth}
          strokeLinecap="round"
          className="stroke-mark-glyph"
        />
        <path
          d={GLYPH.bar}
          fill="none"
          strokeWidth={GLYPH.strokeWidth}
          strokeLinecap="round"
          className="stroke-mark-glyph"
        />
        <circle cx={dot.cx} cy={dot.cy} r={dot.r} className="fill-mark-dot" />
      </g>
    </svg>
  );
  if (!label) return svg;
  return (
    <span role="img" aria-label={label} className="inline-flex shrink-0">
      {svg}
    </span>
  );
}

/** The lockup: the mark, then "amnifi" (regular, softened) and "finance"
 * (bold) in Bricolage Grotesque, the Amnifi wordmark face. */
export function FinanceLogo({
  className,
  size = 28,
  showText = true,
  textClassName,
}: {
  className?: string;
  size?: number;
  showText?: boolean;
  textClassName?: string;
}) {
  return (
    <div
      className={cn(
        "group inline-flex items-center gap-2.5 select-none",
        className,
      )}
    >
      <FinanceMark
        size={size}
        label={showText ? undefined : "Amnifi Finance"}
      />
      {showText && (
        <span
          translate="no"
          className={cn(
            "font-brand text-lg leading-none tracking-[-0.035em] whitespace-nowrap text-foreground",
            textClassName,
          )}
        >
          <span className="font-normal opacity-65">amnifi</span>{" "}
          <span className="font-bold">finance</span>
        </span>
      )}
    </div>
  );
}
