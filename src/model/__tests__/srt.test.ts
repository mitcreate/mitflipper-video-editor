import { describe, expect, it } from "vitest";
import {
  findActiveCaptions,
  formatSrt,
  formatSrtTimestamp,
  parseSrt,
  parseSrtTimestamp,
  sortAndNormalizeCaptions,
} from "../srt";

describe("SRT parser, formatter, and Hindi caption timing logic", () => {
  it("parses and formats SRT timestamps accurately across comma/dot delimiters", () => {
    expect(parseSrtTimestamp("00:01:23,450")).toBe(83.45);
    expect(parseSrtTimestamp("01:02:03.250")).toBe(3723.25);
    expect(parseSrtTimestamp("02:10,500")).toBe(130.5);
    expect(formatSrtTimestamp(83.45)).toBe("00:01:23,450");
    expect(formatSrtTimestamp(3723.25)).toBe("01:02:03,250");
  });

  it("parses CRLF/BOM Hindi Devanagari SRT cues and roundtrips cleanly", () => {
    const raw =
      "\uFEFF1\r\n00:00:01,000 --> 00:00:04,500\r\nनमस्ते दोस्तों! आज का वीडियो शुरू करते हैं।\r\nदूसरी लाइन\r\n\r\n2\r\n00:00:05,250 --> 00:00:08,000\r\n<b>Subscribe</b> और लाइक जरूर करें।\r\n";

    const cues = parseSrt(raw);
    expect(cues).toHaveLength(2);
    expect(cues[0].start).toBe(1);
    expect(cues[0].end).toBe(4.5);
    expect(cues[0].text).toContain("नमस्ते दोस्तों");
    expect(cues[0].text).toContain("दूसरी लाइन");
    expect(cues[1].text).toBe("Subscribe और लाइक जरूर करें।");

    const exported = formatSrt(cues);
    const reParsed = parseSrt(exported);
    expect(reParsed).toHaveLength(2);
    expect(reParsed[0].start).toBe(1);
    expect(reParsed[1].end).toBe(8);
    expect(reParsed[1].text).toBe(cues[1].text);
  });

  it("rejects inverted timestamps and finds active cues at timeline times", () => {
    expect(() => parseSrt("1\n00:00:05,000 --> 00:00:02,000\nBad")).toThrow();

    const ordered = sortAndNormalizeCaptions([
      { id: "b", start: 5, end: 7, text: "Second" },
      { id: "a", start: 1, end: 3.5, text: "First" },
    ]);
    expect(ordered.map((c) => c.id)).toEqual(["a", "b"]);
    expect(findActiveCaptions(ordered, 0.5)).toHaveLength(0);
    expect(findActiveCaptions(ordered, 2.0).map((c) => c.id)).toEqual(["a"]);
    expect(findActiveCaptions(ordered, 3.5)).toHaveLength(0);
    expect(findActiveCaptions(ordered, 5.0).map((c) => c.id)).toEqual(["b"]);
  });
});
