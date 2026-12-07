import type { QueueRow } from '../../shared/types'

/** A cancelled metadata request must stay cancelled on repeated cancellation. */
export function isMetadataCancellation(status: QueueRow['status'], hasMedia: boolean, pending: boolean): boolean {
  return pending || status === 'fetching' || (status === 'cancelled' && !hasMedia)
}
