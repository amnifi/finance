import { describe, expect, it } from "vitest";
import { parseEmbeddings } from "./embed";

describe("parseEmbeddings", () => {
  it("orders vectors by index, not by position", () => {
    expect(
      parseEmbeddings(
        {
          data: [
            { index: 1, embedding: [0, 1] },
            { index: 0, embedding: [1, 0] },
          ],
        },
        2,
      ),
    ).toEqual([
      [1, 0],
      [0, 1],
    ]);
  });

  it("refuses a partial answer", () => {
    expect(parseEmbeddings({ data: [{ index: 0, embedding: [1] }] }, 2)).toBe(
      null,
    );
  });

  it("refuses malformed or mixed-width vectors", () => {
    expect(
      parseEmbeddings({ data: [{ index: 0, embedding: ["x"] }] }, 1),
    ).toBeNull();
    expect(
      parseEmbeddings(
        {
          data: [
            { index: 0, embedding: [1, 0] },
            { index: 1, embedding: [1] },
          ],
        },
        2,
      ),
    ).toBeNull();
    expect(parseEmbeddings(null, 1)).toBeNull();
  });
});
