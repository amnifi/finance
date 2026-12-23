import { describe, expect, it } from "vitest";
import {
  BILL_MAX_FILE_SIZE_MB_LIMIT,
  BILL_MAX_FILES_LIMIT,
  DEFAULT_BILL_UPLOAD_SETTINGS,
  parseBillUploadSettings,
} from "@/lib/settings/bill-uploads";
import { cleanBillFileName, sniffBillType } from "./attachment-files";

const bytes = (...values: number[]) => new Uint8Array(values);

describe("sniffBillType", () => {
  it("recognises the accepted formats from their bytes", () => {
    expect(sniffBillType(new TextEncoder().encode("%PDF-1.7"))).toBe(
      "application/pdf",
    );
    expect(
      sniffBillType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)),
    ).toBe("image/png");
    expect(sniffBillType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(sniffBillType(new TextEncoder().encode("GIF89a"))).toBe("image/gif");
    expect(
      sniffBillType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ")),
    ).toBe("image/webp");
  });

  it("refuses markup whatever the file was called", () => {
    expect(sniffBillType(new TextEncoder().encode("<svg xmlns="))).toBeNull();
    expect(
      sniffBillType(new TextEncoder().encode("<!doctype html>")),
    ).toBeNull();
    expect(sniffBillType(bytes())).toBeNull();
  });
});

describe("cleanBillFileName", () => {
  it("drops directories and control characters and uses the real extension", () => {
    expect(cleanBillFileName("../../etc/bill.html", "application/pdf")).toBe(
      "bill.pdf",
    );
    expect(cleanBillFileName('in"voice\n.PNG', "image/png")).toBe(
      "invoice.png",
    );
    expect(cleanBillFileName("", "image/jpeg")).toBe("bill.jpg");
  });
});

describe("parseBillUploadSettings", () => {
  it("falls back to defaults for a missing or malformed row", () => {
    expect(parseBillUploadSettings(undefined)).toEqual(
      DEFAULT_BILL_UPLOAD_SETTINGS,
    );
    expect(
      parseBillUploadSettings({ maxFiles: "9", connectorIds: "x" }),
    ).toEqual(DEFAULT_BILL_UPLOAD_SETTINGS);
  });

  it("clamps limits to the hard ceilings and dedupes destinations", () => {
    expect(
      parseBillUploadSettings({
        maxFiles: 999,
        maxFileSizeMb: 0,
        connectorIds: ["a", "a", 3, "b"],
      }),
    ).toEqual({
      maxFiles: BILL_MAX_FILES_LIMIT,
      maxFileSizeMb: 1,
      connectorIds: ["a", "b"],
    });
    expect(parseBillUploadSettings({ maxFileSizeMb: 500 }).maxFileSizeMb).toBe(
      BILL_MAX_FILE_SIZE_MB_LIMIT,
    );
  });
});
