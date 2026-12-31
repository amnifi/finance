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
  it("recognises each new label after a run of isolated digits", () => {
    const text =
      "1 2 3 Account No: 5 0 1 0 0 0 1 2 3 4   Card No: 4 1 1 1 2 3 4 5 6";
    expect(numbersIn(text).map((n) => [n.kind, n.value])).toEqual([
      ["account", "5010001234"],
      ["account", "411123456"],
    ]);
    expect(mask(text).replace(/ +/g, " ")).toBe(
      "1 2 3 Account No: [hidden] Card No: [hidden]",
    );
  });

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

describe("any separator", () => {
  it.each([
    ["slashes", "4111/1111/1111/4321"],
    ["non-breaking spaces", "4111\u00a01111\u00a01111\u00a04321"],
    ["thin spaces", "4111\u20091111\u20091111\u20094321"],
    ["en dashes", "4111\u20131111\u20131111\u20134321"],
    ["minus signs", "4111\u22121111\u22121111\u22124321"],
    ["a starred tail after a slash", "XXXX/XXXX/XXXX/1234"],
  ])("hides a card number set apart by %s", (_, number) => {
    expect(mask(`TRF ${number}${far}250.00`).replace(/ +/g, " ")).toBe(
      "TRF [hidden] 250.00",
    );
  });

  it("hides all of a labelled number with slashes", () => {
    expect(mask("A/c No: 4111/1111/1111/4321")).toBe("A/c No: [hidden]");
  });

  it("finds a header number again with slashes in it", () => {
    const known = masker(["Ref 50100012341234"], { name: "", emails: [] });
    expect(known("TRF 501/0001/234/1234")).toBe("TRF [hidden]");
  });
});

describe("short groups", () => {
  it.each([
    "501 001 234 123 4",
    groups("501", "001", "234", "123", "4"),
    groups("50", "10", "00", "12", "34", "12"),
    "50100 01234 12340",
    groups("987", "654", "321"),
  ])("hides %j", (number) => {
    expect(mask(`TRF ${number}${far}250.00`).replace(/ +/g, " ")).toBe(
      "TRF [hidden] 250.00",
    );
  });
});

describe("unbroken numbers", () => {
  it.each([
    "TRF 4111111111111111",
    "TRF 378282246310005",
    "POS5555555555554444 SHOP",
  ])("hides the card number in %j", (line) => {
    expect(mask(line)).toContain("[hidden]");
    expect(mask(line)).not.toMatch(/\d{5}/);
  });

  it.each(["UPI 612345678901", "REF 4111111111111112", "REF 9111111111111111"])(
    "keeps %j",
    (line) => {
      expect(mask(line)).toBe(line);
    },
  );

  const headed = masker(["Card No: XXXXXXXXXXXX4321"], {
    name: "",
    emails: [],
  });

  it.each(["987654321", "612345674321", "501000123456784321"])(
    "hides %s, which ends as the header's number does",
    (number) => {
      expect(headed(`TRF ${number}`)).toBe("TRF [hidden]");
    },
  );

  it("keeps a reference that ends otherwise", () => {
    expect(headed("UPI 612345678901")).toBe("UPI 612345678901");
  });
});

describe("phones and PAN in other groupings", () => {
  it.each([
    "987-654-3210",
    "9876 543210",
    groups("9876", "543210"),
    "98 76 54 32 10",
    "AB CDE 1234 F",
    "ABCDE 12 34 F",
    groups("AB", "CDE", "1234", "F"),
  ])("hides %j", (detail) => {
    expect(mask(`CALL ${detail}${far}250.00`).replace(/ +/g, " ")).toBe(
      "CALL [hidden] 250.00",
    );
  });
});

describe("a mobile written with 91 and no plus", () => {
  it.each([
    "919876543210",
    "919876543210@ybl",
    "UPI-919876543210-X",
    "91 98765 43210",
    "+91 (98765) 43210",
    "abcde1234f",
    "PANABCDE1234F",
    "pan:abcde1234f",
  ])("hides %j", (detail) => {
    expect(mask(`PAY ${detail}`)).toContain("[hidden]");
    expect(mask(`PAY ${detail}`)).not.toMatch(/\d{4}/);
  });

  it.each(["612345678901", "915123456789", "9198765432101"])(
    "keeps the reference %s",
    (reference) => {
      expect(mask(`UPI ${reference}`)).toBe(`UPI ${reference}`);
    },
  );

  it.each(["ravi.k@example", "ravi.k@exa", "ravi.k@"])(
    "hides the owner's cut-off email %j whole",
    (cut) => {
      const own = masker([], { name: "", emails: ["ravi.k@example.com"] });
      expect(own(`PAY ${cut}`)).toBe("PAY [hidden]");
    },
  );
});
