import { describe, expect, it } from "@jest/globals";

import { fabHiddenAfterScroll } from "./fab-visibility";

const page = { viewport: 800, content: 2000 };

describe("fabHiddenAfterScroll", () => {
  it("hides when scrolling down past the top", () => {
    expect(fabHiddenAfterScroll(false, { ...page, y: 200, lastY: 150 })).toBe(
      true,
    );
  });

  it("shows again when scrolling up", () => {
    expect(fabHiddenAfterScroll(true, { ...page, y: 400, lastY: 450 })).toBe(
      false,
    );
  });

  it("ignores small moves", () => {
    expect(fabHiddenAfterScroll(true, { ...page, y: 403, lastY: 400 })).toBe(
      true,
    );
    expect(fabHiddenAfterScroll(false, { ...page, y: 403, lastY: 400 })).toBe(
      false,
    );
  });

  it("shows at the top", () => {
    expect(fabHiddenAfterScroll(true, { ...page, y: 10, lastY: 0 })).toBe(
      false,
    );
  });

  it("shows at the end, where the bottom padding keeps the last row clear", () => {
    expect(fabHiddenAfterScroll(true, { ...page, y: 1195, lastY: 1100 })).toBe(
      false,
    );
  });
});
