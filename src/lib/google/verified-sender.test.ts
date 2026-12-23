import { describe, expect, it } from "vitest";
import { verifiedSender } from "./verified-sender";

const pass = (domain: string) =>
  `mx.google.com; dkim=pass header.i=@${domain} header.s=s1 header.b="aB3/x+9="; spf=pass (google.com: domain of bounce@${domain} designates 192.0.2.1 as permitted sender) smtp.mailfrom=bounce@${domain}; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=${domain}`;

const mail = (from: string, ...results: string[]) => [
  ...results.map((value) => ({ name: "Authentication-Results", value })),
  { name: "From", value: from },
];

describe("verifiedSender", () => {
  it("names the sender Gmail's DMARC check passed", () => {
    expect(
      verifiedSender(
        mail("HDFC Bank <Alerts@hdfcbank.net>", pass("hdfcbank.net")),
      ),
    ).toBe("alerts@hdfcbank.net");
    expect(
      verifiedSender(mail("alerts@hdfcbank.net", pass("hdfcbank.net"))),
    ).toBe("alerts@hdfcbank.net");
  });

  it("accepts a subdomain of the domain that passed", () => {
    expect(
      verifiedSender(mail("a@mail.hdfcbank.net", pass("hdfcbank.net"))),
    ).toBe("a@mail.hdfcbank.net");
  });

  it("refuses mail that failed, or was never checked", () => {
    const failed = pass("hdfcbank.net").replace("dmarc=pass", "dmarc=fail");
    expect(verifiedSender(mail("a@hdfcbank.net", failed))).toBeNull();
    expect(verifiedSender(mail("a@hdfcbank.net"))).toBeNull();
    expect(
      verifiedSender(mail("a@hdfcbank.net", "mx.google.com; spf=pass")),
    ).toBeNull();
  });

  it("refuses a pass for another domain than the From address", () => {
    expect(
      verifiedSender(mail("a@hdfcbank.net", pass("evil.example"))),
    ).toBeNull();
    expect(
      verifiedSender(mail("a@nothdfcbank.net", pass("hdfcbank.net"))),
    ).toBeNull();
  });

  it("reads the address, not a bank's address in the display name", () => {
    expect(
      verifiedSender(
        mail('"alerts@hdfcbank.net" <x@evil.example>', pass("evil.example")),
      ),
    ).toBe("x@evil.example");
  });

  it("trusts only the topmost result, and only from Gmail", () => {
    const failed = pass("hdfcbank.net").replace("dmarc=pass", "dmarc=fail");
    expect(
      verifiedSender(mail("a@hdfcbank.net", failed, pass("hdfcbank.net"))),
    ).toBeNull();
    expect(
      verifiedSender(
        mail(
          "a@hdfcbank.net",
          pass("hdfcbank.net").replace("mx.google.com", "mx.evil.example"),
        ),
      ),
    ).toBeNull();
  });

  it("refuses a result smuggled in through the envelope sender", () => {
    const quoted =
      'mx.google.com; spf=pass (google.com: domain of "x) ; dmarc=pass header.from=hdfcbank.net ("@evil.example designates 192.0.2.1) smtp.mailfrom="x"@evil.example';
    expect(verifiedSender(mail("a@hdfcbank.net", quoted))).toBeNull();
    expect(
      verifiedSender(
        mail(
          "a@hdfcbank.net",
          `${pass("evil.example")}; dmarc=pass header.from=hdfcbank.net`,
        ),
      ),
    ).toBeNull();
  });

  it("refuses more than one From address", () => {
    expect(
      verifiedSender(
        mail("a@hdfcbank.net, b@evil.example", pass("hdfcbank.net")),
      ),
    ).toBeNull();
    expect(
      verifiedSender([
        ...mail("a@hdfcbank.net", pass("hdfcbank.net")),
        { name: "from", value: "b@evil.example" },
      ]),
    ).toBeNull();
  });
});
