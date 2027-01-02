'use strict';
const test = require('node:test');
const assert = require('node:assert');
const UiState = require('../src/core/ui-state');

const accounts = () => ([
  { id: 'a', service: 'muse', label: 'A' },
  { id: 'b', service: 'muse', label: 'B' },
  { id: 'c', service: 'gemini', label: 'C' },
  { id: 'd', service: 'muse', label: 'D' }
]);
const ids = (list) => list.map((a) => a.id);

test('moveAccount reorders within the same service group', () => {
  assert.deepStrictEqual(ids(UiState.moveAccount(accounts(), 'd', 'a', 'before')), ['d', 'a', 'b', 'c']);
  assert.deepStrictEqual(ids(UiState.moveAccount(accounts(), 'a', 'd', 'after')), ['b', 'c', 'd', 'a']);
  assert.deepStrictEqual(ids(UiState.moveAccount(accounts(), 'b', 'a', 'before')), ['b', 'a', 'c', 'd']);
});

test('moveAccount rejects cross-service and invalid drops without mutating', () => {
  const original = accounts();
  assert.deepStrictEqual(ids(UiState.moveAccount(original, 'a', 'c', 'before')), ['a', 'b', 'c', 'd']);
  assert.deepStrictEqual(ids(UiState.moveAccount(original, 'a', 'a', 'after')), ['a', 'b', 'c', 'd']);
  assert.deepStrictEqual(ids(UiState.moveAccount(original, 'x', 'a', 'before')), ['a', 'b', 'c', 'd']);
  assert.deepStrictEqual(ids(original), ['a', 'b', 'c', 'd']);
});

test('sanitizeAccountDraft keeps fields, custom colour and touched flags', () => {
  const draft = UiState.sanitizeAccountDraft({
    service: 'muse', label: 'Personale', url: 'https://muse.ai',
    color: '#0D7280', touched: { label: true, url: false, color: true }
  }, ['muse', 'gemini', 'custom']);
  assert.deepStrictEqual(draft, {
    service: 'muse', label: 'Personale', url: 'https://muse.ai',
    color: '#0d7280', touched: { label: true, url: false, color: true }
  });
});

test('sanitizeAccountDraft rejects unknown service and bad shapes', () => {
  assert.strictEqual(UiState.sanitizeAccountDraft(null, ['muse']), null);
  assert.strictEqual(UiState.sanitizeAccountDraft({ service: 'nope' }, ['muse']), null);
  const draft = UiState.sanitizeAccountDraft({ service: 'muse', color: 'red' }, ['muse']);
  assert.strictEqual(draft.color, null);
  assert.deepStrictEqual(draft.touched, { label: false, url: false, color: false });
});
