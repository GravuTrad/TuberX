import { expect, test } from 'bun:test'
import { isMetadataCancellation } from '../electron/queue/metadataCancel'

test('repeated metadata cancellation cannot restore an empty row to ready', () => {
  expect(isMetadataCancellation('fetching', false, false)).toBe(true)
  expect(isMetadataCancellation('cancelled', false, false)).toBe(true)
  expect(isMetadataCancellation('ready', false, true)).toBe(true)
  expect(isMetadataCancellation('cancelled', true, false)).toBe(false)
  expect(isMetadataCancellation('downloading', true, false)).toBe(false)
})
