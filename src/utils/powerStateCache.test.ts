/*********************************************************************
 * Copyright (c) Intel Corporation 2026
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { vi } from 'vitest'
import { CIRAHandler } from '../amt/CIRAHandler.js'
import { DeviceAction } from '../amt/DeviceAction.js'
import { HttpHandler } from '../amt/HttpHandler.js'
import { ReleasableCIRAHandler } from '../amt/ReleasableCIRAHandler.js'
import Bottleneck from 'bottleneck'
import { serviceAvailableToElement } from '../test/helper/wsmanResponses.js'
import { TIMEOUT_MESSAGE, TimeoutError } from './timeoutOpManagement.js'
import { Environment } from './Environment.js'
import { config } from '../test/helper/config.js'
import { cachePowerState, hideCachedPowerStateWhenDisabled, refreshCachedPowerState } from './powerStateCache.js'

describe('power state cache', () => {
  const guid = '4c4c4544-004b-4210-8033-b6c04f504633'
  let req
  let updatePowerStateSpy
  let powerStateSpy
  let osPowerStateGetSpy
  let releaseSpy
  let requestChannel
  let httpHandler: HttpHandler
  let limiter: Bottleneck
  const ciraSocket: any = { tag: { nodeid: guid } }

  beforeEach(() => {
    Environment.Config = { ...config, power_state_cache_enabled: true }
    httpHandler = new HttpHandler()
    limiter = new Bottleneck()
    const requestHandler = new CIRAHandler(httpHandler, 'admin', 'P@ssw0rd', limiter)
    // the channel the REST request itself used; WebServer.afterResponse owns closing it
    requestChannel = { CloseChannel: vi.fn() }
    requestHandler.channel = requestChannel
    const device = new DeviceAction(requestHandler, ciraSocket)
    updatePowerStateSpy = vi.fn().mockResolvedValue(true)
    req = { deviceAction: device, db: { devices: { updatePowerState: updatePowerStateSpy } }, tenantId: 't1' }
    // refreshCachedPowerState reads through a DeviceAction of its own, so spy on the class
    powerStateSpy = vi
      .spyOn(DeviceAction.prototype, 'getPowerState')
      .mockResolvedValue(serviceAvailableToElement.Envelope.Body as any)
    osPowerStateGetSpy = vi.spyOn(DeviceAction.prototype, 'getOSPowerSavingState').mockResolvedValue({
      Body: { IPS_PowerManagementService: { OSPowerSavingState: '3' } }
    } as any)
    releaseSpy = vi.spyOn(ReleasableCIRAHandler.prototype, 'release')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('hideCachedPowerStateWhenDisabled', () => {
    const device = {
      guid,
      powerState: 2,
      osPowerSavingState: 3,
      powerStateUpdatedAt: new Date('2026-01-01T00:00:00Z')
    } as any

    it('returns the device untouched when the power state cache is enabled', () => {
      expect(hideCachedPowerStateWhenDisabled(device)).toBe(device)
    })
    it('nulls the cached fields without mutating the device when the power state cache is disabled', () => {
      Environment.Config.power_state_cache_enabled = false
      expect(hideCachedPowerStateWhenDisabled(device)).toEqual({
        guid,
        powerState: null,
        osPowerSavingState: null,
        powerStateUpdatedAt: null
      })
      expect(device.powerState).toBe(2)
    })
    it('passes a missing device through', () => {
      Environment.Config.power_state_cache_enabled = false
      expect(hideCachedPowerStateWhenDisabled(null)).toBeNull()
    })
  })

  describe('cachePowerState', () => {
    it('writes the reading with the tenant', async () => {
      const at = new Date()
      await cachePowerState(req, guid, 2, 3, at)
      expect(updatePowerStateSpy).toHaveBeenCalledWith(guid, 2, 3, at, 't1')
    })
    it('does not throw when the write fails', async () => {
      updatePowerStateSpy.mockRejectedValueOnce(new Error('db down'))
      await expect(cachePowerState(req, guid, 2, 3, new Date())).resolves.toBeUndefined()
    })
    it('writes nothing when the power state cache is disabled', async () => {
      Environment.Config.power_state_cache_enabled = false
      await cachePowerState(req, guid, 2, 3, new Date())
      expect(updatePowerStateSpy).not.toHaveBeenCalled()
    })
  })

  describe('refreshCachedPowerState', () => {
    it('reads both values and caches them', async () => {
      const before = new Date()
      await refreshCachedPowerState(req, guid)
      expect(powerStateSpy).toHaveBeenCalled()
      expect(osPowerStateGetSpy).toHaveBeenCalled()
      const [
        g,
        powerState,
        osPowerSavingState,
        readStartedAt,
        tenantId
      ] = updatePowerStateSpy.mock.calls[0]
      expect(g).toBe(guid)
      expect(powerState).toBe(4)
      expect(osPowerSavingState).toBe(3)
      expect(readStartedAt.getTime()).toBeGreaterThanOrEqual(before.getTime())
      expect(tenantId).toBe('t1')
    })
    it('caches OS power saving state as 0 when that read fails', async () => {
      osPowerStateGetSpy.mockRejectedValueOnce(new Error('boom'))
      await refreshCachedPowerState(req, guid)
      expect(updatePowerStateSpy).toHaveBeenCalledWith(guid, 4, 0, expect.any(Date), 't1')
    })
    it('does not read the device or write when the power state cache is disabled', async () => {
      Environment.Config.power_state_cache_enabled = false
      await refreshCachedPowerState(req, guid)
      expect(powerStateSpy).not.toHaveBeenCalled()
      expect(osPowerStateGetSpy).not.toHaveBeenCalled()
      expect(updatePowerStateSpy).not.toHaveBeenCalled()
      // no channel of its own is set up, so there is nothing to release
      expect(releaseSpy).not.toHaveBeenCalled()
    })
    it('writes nothing when the power state is missing', async () => {
      powerStateSpy.mockResolvedValueOnce(null)
      await refreshCachedPowerState(req, guid)
      expect(updatePowerStateSpy).not.toHaveBeenCalled()
    })
    it('writes nothing and does not throw when the power state read times out', async () => {
      powerStateSpy.mockRejectedValueOnce(new TimeoutError(TIMEOUT_MESSAGE))
      await expect(refreshCachedPowerState(req, guid)).resolves.toBeUndefined()
      expect(updatePowerStateSpy).not.toHaveBeenCalled()
      expect(releaseSpy).toHaveBeenCalledTimes(1)
    })
    it('reads on a channel of its own, on the same connection and with the same credentials and limiter', async () => {
      await refreshCachedPowerState(req, guid)

      const readAction = powerStateSpy.mock.contexts[0] as DeviceAction
      expect(readAction).not.toBe(req.deviceAction)
      expect(readAction.ciraHandler).toBeInstanceOf(ReleasableCIRAHandler)
      expect(readAction.ciraHandler).not.toBe(req.deviceAction.ciraHandler)
      expect(readAction.ciraSocket).toBe(ciraSocket)
      expect(readAction.ciraHandler.httpHandler).toBe(httpHandler)
      expect(readAction.ciraHandler.username).toBe('admin')
      expect(readAction.ciraHandler.password).toBe('P@ssw0rd')
      expect(readAction.ciraHandler.limiter).toBe(limiter)
      // both reads share that one handler
      expect((osPowerStateGetSpy.mock.contexts[0] as DeviceAction).ciraHandler).toBe(readAction.ciraHandler)
    })
    it('does not throw when the request has no device action to read through', async () => {
      // called after the response is sent, so an error here must not reach the route
      req.deviceAction = undefined

      await expect(refreshCachedPowerState(req, guid)).resolves.toBeUndefined()

      expect(powerStateSpy).not.toHaveBeenCalled()
      expect(updatePowerStateSpy).not.toHaveBeenCalled()
      expect(releaseSpy).not.toHaveBeenCalled()
    })
    it('releases its channel after a successful read', async () => {
      await refreshCachedPowerState(req, guid)

      expect(releaseSpy).toHaveBeenCalledTimes(1)
      expect(releaseSpy.mock.contexts[0]).toBe((powerStateSpy.mock.contexts[0] as DeviceAction).ciraHandler)
      // the write to the cache happens before the channel is released
      expect(updatePowerStateSpy.mock.invocationCallOrder[0]).toBeLessThan(releaseSpy.mock.invocationCallOrder[0])
    })
    it('never closes the channel that belongs to the request', async () => {
      await refreshCachedPowerState(req, guid)
      powerStateSpy.mockRejectedValueOnce(new Error('boom'))
      await refreshCachedPowerState(req, guid)

      expect(requestChannel.CloseChannel).not.toHaveBeenCalled()
    })
    it.each([
      ['the power state is missing', (): void => powerStateSpy.mockResolvedValueOnce(null)],
      ['the power state read throws', (): void => powerStateSpy.mockRejectedValueOnce(new Error('boom'))],
      ['the OS power saving read fails', (): void => osPowerStateGetSpy.mockRejectedValueOnce(new Error('boom'))],
      [
        'the OS power saving read times out',
        (): void => osPowerStateGetSpy.mockRejectedValueOnce(new TimeoutError(TIMEOUT_MESSAGE))
      ],
      ['the cache write fails', (): void => updatePowerStateSpy.mockRejectedValueOnce(new Error('db down'))]
    ])('releases its channel when %s', async (_name, arrange) => {
      arrange()

      await expect(refreshCachedPowerState(req, guid)).resolves.toBeUndefined()

      expect(releaseSpy).toHaveBeenCalledTimes(1)
    })
  })
})
