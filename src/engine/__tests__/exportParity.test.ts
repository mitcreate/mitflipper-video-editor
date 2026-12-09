import { describe, expect, it } from "vitest";
import { buildCaptionTimelineSegments } from "../exportOverlays";
import { parseSrt } from "../../model/srt";

describe("Export caption timeline and preview-to-export parity planning", () => {
  it("builds contiguous gap-free ffconcat caption slots over full timeline duration", () => {
    const cues = parseSrt(
      "1\n00:00:02,000 --> 00:00:04,500\nपहली लाइन\n\n2\n00:00:06,000 --> 00:00:08,000\nSecond Line"
    );
    const slots = buildCaptionTimelineSegments(cues, 10);

    expect(slots).toEqual([
      { start: 0, end: 2, cueIndex: null },
      { start: 2, end: 4.5, cueIndex: 0 },
      { start: 4.5, end: 6, cueIndex: null },
      { start: 6, end: 8, cueIndex: 1 },
      { start: 8, end: 10, cueIndex: null },
    ]);

    const coveredSum = slots.reduce((s, x) => s + (x.end - x.start), 0);
    expect(coveredSum).toBeCloseTo(10, 4);
  });

  it("handles overlapping adjacent caption boundaries safely without negative durations", () => {
    const slots = buildCaptionTimelineSegments(
      [
        { id: "c1", start: 0, end: 3.5, text: "A" },
        { id: "c2", start: 3.0, end: 5.0, text: "B" },
      ],
      5
    );
    expect(slots).toHaveLength(2);
    expect(slots[0]).toEqual({ start: 0, end: 3.5, cueIndex: 0 });
    expect(slots[1]).toEqual({ start: 3.5, end: 5, cueIndex: 1 });
  });
});
