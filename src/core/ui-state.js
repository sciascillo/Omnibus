'use strict';
/* Pure helpers for panel ("casella") colours and split proportions.
   Shared by the renderer (script tag -> window.OmnibusUiState) and the
   Node test suite (require). No DOM, no Electron. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.OmnibusUiState = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const SPLIT_MIN = 0.2;
  const SPLIT_MAX = 0.8;

  /* Valid #rrggbb colour or null ("no colour" for a casella). */
  function normalizeColor(value) {
    return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
      ? value.toLowerCase()
      : null;
  }

  function clampSplit(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0.5;
    return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, num));
  }

  /* Split ratio from a pointer position inside the matrix box.
     Keeps both sides at least minPx wide/tall when the box allows it. */
  function splitFromPointer(offset, size, minPx) {
    if (!size || size <= 0) return 0.5;
    let ratio = offset / size;
    const min = minPx || 220;
    if (size > min * 2) ratio = Math.min(1 - min / size, Math.max(min / size, ratio));
    return clampSplit(ratio);
  }

  function defaultSplits() {
    return { 2: { col: 0.5 }, 4: { col: 0.5, row: 0.5 } };
  }

  /* Sanitizes persisted splits (per module): unknown shapes reset to
     50/50, ratios clamp to [0.2, 0.8]. */
  function sanitizeSplits(raw) {
    const splits = defaultSplits();
    if (raw && typeof raw === 'object') {
      if (raw[2] && typeof raw[2] === 'object') splits[2].col = clampSplit(raw[2].col);
      if (raw[4] && typeof raw[4] === 'object') {
        splits[4].col = clampSplit(raw[4].col);
        splits[4].row = clampSplit(raw[4].row);
      }
    }
    return splits;
  }

  return { SPLIT_MIN, SPLIT_MAX, normalizeColor, clampSplit, splitFromPointer, defaultSplits, sanitizeSplits };
});
