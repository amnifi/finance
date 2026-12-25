import { describe, expect, it } from "vitest";
import { masker, numbersIn } from "./statement-mask";

const mask = masker([], { name: "Asha Sample", emails: [] });
const gap = " ".repeat(5);
const far = " ".repeat(40);
const groups = (...parts: string[]) => parts.join(gap);

describe("a number printed in groups is hidden", () => {
  it.each([
    ["a card number", groups("4111", "1111", "1111", "4321")],
    ["uneven gaps", "4111     1111 1111         4321"],
    ["very wide gaps", ["4111", "1111", "1111", "4321"].join(far)],
    ["tabs", "4111\t1111\t\t1111\t4321"],
    ["dashes and dots", "4111 - 1111.1111 -- 4321"],
    ["an account number", groups("5010", "0012", "3412", "34")],
    ["twelve digits", groups("5010", "0012", "3412")],
    ["eleven digits", groups("3012", "3456", "789")],
    ["nineteen digits", groups("6011", "1111", "1111", "1111", "117")],
    ["an Amex number", groups("3782", "822463", "10005")],
    ["a Diners number", groups("3056", "930902", "5904")],
    ["a part-starred number", groups("5234", "XXXX", "XXXX", "1234")],
    ["a starred run apart from its tail", groups("XXXXXXXX", "1234")],
  ])("%s", (_, number) => {
    const line = `02/12/26   TRF TO ${number}${far}250.00`;
    expect(mask(line).replace(/ +/g, " ")).toBe(
      "02/12/26 TRF TO [hidden] 250.00",
    );
  });

  it.each([
    "Card No:4111     1111     1111     4321",
    "CardNo4111     1111     1111     4321",
    "CardNo4111111111114321",
    "A/cNo.50100012341234",
    "Account No:     501000     12341234",
    "Card No:     41111111     11114321",
  ])("with its label, as in %s", (line) => {
    expect(mask(line)).not.toMatch(/\d{3}/);
  });
});

describe("figures in neighbouring columns are kept", () => {
  it.each([
    "02/12/26   SHOP   612345678901     1500     9750",
    "02/12/26   SHOP   1500     9750",
    "02/12/26   SHOP   75000     85000".replace("     ", far),
    "02/12/26   SHOP   1,500.00     9,750.00     1,11,250.00",
    "02/12/26   CHQ 123456     612345678901     250.00",
    "02/12/26   05/12/26     2026-12-05     250.00",
    "Statement period 01/12/26 to 31/12/26",
    "02/12/26   PAID TO CARD   1500",
    "Total Amount Due     2000",
  ])("%s", (line) => {
    expect(mask(line)).toBe(line);
  });

  it.each([
    [`TRF ${groups("4111", "1111", "1111", "4321")}${far}500`, "500"],
    [`TRF ${groups("4111", "1111", "1111", "4321")}${far}1500`, "1500"],
    [`TRF ${groups("5010", "0012", "3412")}${far}500`, "500"],
    ["TRF CARD 4321   1500", "1500"],
  ])("the amount after %j", (line, amount) => {
    const sent = mask(line);
    expect(sent).toContain("[hidden]");
    expect(sent.endsWith(amount)).toBe(true);
  });
});

describe("other details spaced apart are hidden", () => {
  it.each([
    groups("98765", "43210"),
    groups("+91", "98765", "43210"),
    groups("9876", "543", "210"),
    groups("080", "1234", "5678"),
    groups("1800", "208", "2345"),
    groups("ABCDE", "1234", "F"),
    "asha.k     @     example.com",
    "x @ example . net",
  ])("%s", (detail) => {
    expect(mask(`CALL ${detail}${far}250.00`).replace(/ +/g, " ")).toBe(
      "CALL [hidden] 250.00",
    );
  });
});

describe("numbersIn", () => {
  it.each([
    [`Card No: ${groups("4111", "1111", "1111", "4321")}`, "4111111111114321"],
    [`Account No: ${groups("5010", "0012", "3412", "34")}`, "50100012341234"],
  ])("reads %j as one labelled number", (line, value) => {
    expect(numbersIn(line).map((n) => [n.value, n.kind])).toEqual([
      [value, "account"],
    ]);
  });

  it("stays fast on a long line of groups", () => {
    const started = Date.now();
    numbersIn(`Account ${"4111 ".repeat(20_000)}`);
    numbersIn(`Account ${"XX 1 ".repeat(20_000)}`);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
