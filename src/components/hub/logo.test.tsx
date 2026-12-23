import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FinanceLogo } from "./logo";
import { BRAND, GLYPH, markSvgBody } from "./logo-mark";

describe("FinanceLogo", () => {
  it("draws the Amnifi Finance mark inline, not the old PNG", () => {
    const html = renderToStaticMarkup(<FinanceLogo size={28} />);
    expect(html).toContain("<svg");
    expect(html).toContain(GLYPH.stem);
    expect(html).toContain(GLYPH.bar);
    expect(html).toContain('class="fill-mark"');
    expect(html).toContain('class="fill-mark-dot"');
    expect(html).not.toContain("finance-mark");
  });

  it("names itself when the wordmark is hidden", () => {
    const html = renderToStaticMarkup(
      <FinanceLogo size={22} showText={false} />,
    );
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Amnifi Finance"');
  });

  it("hides the mark from screen readers next to the wordmark", () => {
    const html = renderToStaticMarkup(<FinanceLogo size={34} />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain(">amnifi<");
    expect(html).toContain(">finance<");
  });

  it("sizes the mark from the size prop", () => {
    const html = renderToStaticMarkup(<FinanceLogo size={30} />);
    expect(html).toContain('width="30"');
    expect(html).toContain('height="30"');
  });
});

describe("markSvgBody", () => {
  it("uses the given fills and the Amnifi glyph geometry", () => {
    const svg = markSvgBody(BRAND.light);
    expect(svg).toContain('rx="8"');
    expect(svg).toContain(`fill="${BRAND.light.tile}"`);
    expect(svg).toContain(`stroke="${BRAND.light.glyph}"`);
    expect(svg).toContain(`fill="${BRAND.light.dot}"`);
    expect(svg).toContain(`cx="${GLYPH.dot.cx}"`);
  });
});
