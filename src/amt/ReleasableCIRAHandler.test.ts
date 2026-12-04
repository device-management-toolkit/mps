/*********************************************************************
 * Copyright (c) Intel Corporation 2026
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { vi } from 'vitest'
import APFProcessor, { APFProtocol } from './APFProcessor.js'
import { CIRAHandler } from './CIRAHandler.js'
import { HttpHandler } from './HttpHandler.js'
import { ReleasableCIRAHandler } from './ReleasableCIRAHandler.js'
import { Environment } from '../utils/Environment.js'
import { config } from '../test/helper/config.js'
import Common from '../utils/common.js'
import { type CIRASocket } from '../models/models.js'

describe('ReleasableCIRAHandler', () => {
  let handler: ReleasableCIRAHandler
  let superSendSpy: ReturnType<typeof vi.spyOn>

  const mockChannel = (): any => ({ CloseChannel: vi.fn().mockReturnValue(0) })

  beforeEach(() => {
    Environment.Config = { ...config }
    handler = new ReleasableCIRAHandler(new HttpHandler(), 'admin', 'P@ssw0rd')
    superSendSpy = vi.spyOn(CIRAHandler.prototype, 'Send')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('should close its channel when released', () => {
    handler.channel = mockChannel()

    handler.release()

    expect(handler.channel.CloseChannel).toHaveBeenCalledTimes(1)
  })

  it('should not throw when released before any channel was opened', () => {
    expect(() => {
      handler.release()
    }).not.toThrow()
  })

  it('should leave the channel open between requests until released', async () => {
    handler.channel = mockChannel()
    superSendSpy.mockResolvedValue({ statusCode: 200 })

    // enumerate then pull reuse one channel
    await handler.Send(null, '<enumerate/>')
    await handler.Send(null, '<pull/>')

    expect(handler.channel.CloseChannel).not.toHaveBeenCalled()
  })

  it('should return the response from the underlying handler', async () => {
    superSendSpy.mockResolvedValue({ statusCode: 200 })

    await expect(handler.Send(null, '<xml/>')).resolves.toEqual({ statusCode: 200 })
  })

  it('should close a channel reopened by a request that completes after release', async () => {
    const firstChannel = mockChannel()
    const reopenedChannel = mockChannel()
    handler.channel = firstChannel
    let finish: (value: any) => void
    superSendSpy.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      })
    )

    // the request is still running when its caller times out and releases the handler
    const abandoned = handler.Send(null, '<enumerate/>')
    handler.release()
    expect(firstChannel.CloseChannel).toHaveBeenCalledTimes(1)

    // CIRAHandler opens a new channel when an abandoned request carries on
    handler.channel = reopenedChannel
    finish({ statusCode: 200 })
    await abandoned

    expect(reopenedChannel.CloseChannel).toHaveBeenCalledTimes(1)
  })

  it('should close the channel when a request fails after release', async () => {
    handler.channel = mockChannel()
    let fail: (reason: Error) => void
    superSendSpy.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject
      })
    )

    const abandoned = handler.Send(null, '<enumerate/>')
    handler.release()
    fail(new Error('device went away'))

    await expect(abandoned).rejects.toThrow('device went away')
    // once on release, once more when the abandoned request settled
    expect(handler.channel.CloseChannel).toHaveBeenCalledTimes(2)
  })

  it('should close a channel opened by a request that starts after release', async () => {
    handler.release()
    const lateChannel = mockChannel()
    superSendSpy.mockImplementation(async () => {
      handler.channel = lateChannel
      return { statusCode: 200 }
    })

    await handler.Send(null, '<pull/>')

    expect(lateChannel.CloseChannel).toHaveBeenCalledTimes(1)
  })

  describe('against a real CIRA channel', () => {
    let socket: CIRASocket
    let written: string[]

    const confirmOpen = (channelId: number, deviceChannelId: number): void => {
      APFProcessor.channelOpenConfirmation(
        socket,
        17,
        String.fromCharCode(APFProtocol.CHANNEL_OPEN_CONFIRMATION) +
          Common.IntToStr(channelId) +
          Common.IntToStr(deviceChannelId) +
          Common.IntToStr(4096) +
          Common.IntToStr(0)
      )
    }
    const closesSentFor = (deviceChannelId: number): number =>
      written.filter(
        (frame) => frame === String.fromCharCode(APFProtocol.CHANNEL_CLOSE) + Common.IntToStr(deviceChannelId)
      ).length

    beforeEach(() => {
      written = []
      socket = {
        tag: { channels: {}, nextchannelid: 4, nextsourceport: 0, activetunnels: 0, host: 'host', nodeid: 'guid' },
        write: vi.fn((data: Buffer) => {
          written.push(data.toString('binary'))
          return true
        }),
        end: vi.fn(),
        destroy: vi.fn()
      } as any
    })

    it('should send a channel close for its own channel only and leave the connection open', () => {
      // another request has a channel open on the same CIRA connection
      const other = new CIRAHandler(new HttpHandler(), 'admin', 'P@ssw0rd')
      const otherChannel = other.SetupCiraChannel(socket, 16992)
      confirmOpen(otherChannel.channelid, 0)

      handler.channel = handler.SetupCiraChannel(socket, 16992)
      confirmOpen(handler.channel.channelid, 1)
      expect(handler.channel.state).toBe(2)

      handler.release()

      expect(handler.channel.state).toBe(0)
      expect(closesSentFor(1)).toBe(1)
      expect(closesSentFor(0)).toBe(0)
      expect(otherChannel.state).toBe(2)
      expect(socket.end).not.toHaveBeenCalled()
      expect(socket.destroy).not.toHaveBeenCalled()
    })

    it('should send the channel close only once when released again', () => {
      handler.channel = handler.SetupCiraChannel(socket, 16992)
      confirmOpen(handler.channel.channelid, 1)

      handler.release()
      handler.release()

      expect(closesSentFor(1)).toBe(1)
    })

    it('should close a channel that is confirmed only after release', () => {
      handler.channel = handler.SetupCiraChannel(socket, 16992)

      // released while the device has not yet answered the channel open
      handler.release()
      expect(closesSentFor(1)).toBe(0)

      confirmOpen(handler.channel.channelid, 1)
      expect(closesSentFor(1)).toBe(1)
      expect(handler.channel.state).toBe(0)
    })

    it('should write only to the connection the channel was opened on', () => {
      handler.channel = handler.SetupCiraChannel(socket, 16992)
      confirmOpen(handler.channel.channelid, 1)
      // the device reconnects and gets a new socket while the old read is still finishing
      const newSocket = { write: vi.fn(), end: vi.fn(), tag: { channels: {} } } as any

      handler.release()

      expect(closesSentFor(1)).toBe(1)
      expect(newSocket.write).not.toHaveBeenCalled()
    })
  })
})
