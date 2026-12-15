/** Test helper: an `EventSource` whose events the test sends. */

import type { ProjectEventSource } from '@/lib/model/project-events';

export class FakeEventSource implements ProjectEventSource {
  closed = false;
  private readonly listeners = new Map<string, (event: MessageEvent<string>) => void>();

  addEventListener(type: string, listener: (event: MessageEvent<string>) => void) {
    this.listeners.set(type, listener);
  }

  close() {
    this.closed = true;
  }

  emit(type: string, data = '') {
    this.listeners.get(type)?.(new MessageEvent(type, { data }));
  }

  head(revision: number | null) {
    this.emit('model.head', JSON.stringify({ revision, source_kind: revision === null ? null : 'upload' }));
  }

  /** `inPlace`: a live Rhino session's push that stayed in its version. */
  revision(revision: number, inPlace = false) {
    this.emit(
      'model.revision',
      JSON.stringify({
        revision, source_kind: inPlace ? 'plugin' : 'upload', n_added: 0, n_changed: 1, n_removed: 0, in_place: inPlace,
      }),
    );
  }
}
