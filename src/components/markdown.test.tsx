import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { externalHost, Markdown } from "./markdown";

const render = (text: string) =>
  renderToStaticMarkup(<Markdown>{text}</Markdown>);

describe("Markdown", () => {
  it("never renders an <img>, so no remote image is fetched", () => {
    const html = render("![secret](https://evil.example/x.png?d=12345)");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("evil.example");
    expect(html).toContain("[image: secret]");
  });

  it("marks links nofollow and shows the external host", () => {
    const html = render("[docs](https://evil.example/path)");
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toContain("(evil.example)");
  });

  it("shows no host for relative links", () => {
    expect(externalHost("/app/finance")).toBeNull();
    expect(externalHost("mailto:a@b.c")).toBeNull();
  });
});
