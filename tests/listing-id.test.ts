import test from 'node:test'
import assert from 'node:assert/strict'
import { formatPageId, normalizeIdQuery } from '../src/listing-id.ts'

test('page IDs accept shorthand and full-width input without stealing room and station searches', () => {
  for (const text of ['RE-000123', 're123', 'ID: RE-123', 'ＩＤ　ＲＥ－０００１２３']) {
    assert.equal(normalizeIdQuery(text), 'RE-000123')
  }
  assert.equal(normalizeIdQuery('nb-123'), 'NB-000123')
  assert.equal(normalizeIdQuery(formatPageId(1234567)), 'RE-1234567')
  for (const text of ['123', '大崎', '2LDK', 'RE-000000', 'RE-1F', 'NB-123/456', '大崎 RE-123'])
    assert.equal(normalizeIdQuery(text), '')
})
