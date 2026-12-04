/*********************************************************************
 * Copyright (c) Intel Corporation 2026
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { type CIRASocket } from '../models/models.js'
import { CIRAHandler } from './CIRAHandler.js'

/**
 * @description A CIRAHandler for device requests that are not tied to the lifetime of an
 * HTTP response. REST requests have their CIRA channel closed by WebServer.afterResponse;
 * anything else has to close the channel it opened, or it stays open on the device and
 * uses up one of its channel slots.
 *
 * Call release() once the work is done, whether it succeeded, failed or timed out.
 * Only this handler's own channel is closed. The CIRA connection and the channels of
 * other requests are not touched.
 */
export class ReleasableCIRAHandler extends CIRAHandler {
  private released = false

  release(): void {
    this.released = true
    this.closeChannel()
  }

  // operationWithTimeout cannot cancel a request, so one that outlives its timeout keeps
  // running after release(). If the device answers late and the request continues to a
  // further step, CIRAHandler opens a new channel for it. Closing again when that request
  // settles releases that channel too.
  //
  // A request the device never answers does not settle at all, because closing a channel
  // does not reject its pending requests. release() still closes its channel, but the
  // request keeps its slot on the per-device limiter until the device reconnects, as it
  // does for any REST route.
  async Send(socket: CIRASocket, rawXml: string): Promise<any> {
    try {
      return await super.Send(socket, rawXml)
    } finally {
      if (this.released) {
        this.closeChannel()
      }
    }
  }

  private closeChannel(): void {
    // CloseChannel is a no-op for a channel that is already closed or closing
    this.channel?.CloseChannel()
  }
}
