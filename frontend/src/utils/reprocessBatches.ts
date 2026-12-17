/** The sounds of a "reprocess all", each once, in parts of at most REPROCESS_BATCH_SIZE (the server refuses more). */

import { REPROCESS_BATCH_SIZE } from '@/utils/constants';

export function reprocessBatches(urls: readonly string[]): string[][] {
  const unique = [...new Set(urls.filter((url) => url))];
  const batches: string[][] = [];
  for (let start = 0; start < unique.length; start += REPROCESS_BATCH_SIZE) {
    batches.push(unique.slice(start, start + REPROCESS_BATCH_SIZE));
  }
  return batches;
}
