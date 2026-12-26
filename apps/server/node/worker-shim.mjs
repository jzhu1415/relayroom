// Only used by esbuild in the Node bundle. RoomDO's event methods use
// getWebSockets and deserializeAttachment, supplied by the local ws adapter.
export class DurableObject {
  constructor(ctx) {
    this.ctx = ctx;
  }
}
