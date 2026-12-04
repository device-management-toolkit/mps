/*********************************************************************
 * Copyright (c) Intel Corporation 2026
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { vi } from 'vitest'
import Bottleneck from 'bottleneck'
import { PowerStateRefresher } from './PowerStateRefresher.js'
import { TimeoutError } from '../utils/timeoutOpManagement.js'
import { logger, messages } from '../logging/index.js'
import { Environment } from '../utils/Environment.js'
import { config } from '../test/helper/config.js'
import { type IDB } from '../interfaces/IDb.js'
import { type ConnectedDevice } from './ConnectedDevice.js'

const wsman = vi.hoisted(() => ({
  getPowerState: vi.fn(),
  getOSPowerSavingState: vi.fn(),
  release: vi.fn(),
  handlerCreated: vi.fn()
}))
vi.mock('./ReleasableCIRAHandler.js', () => ({
  ReleasableCIRAHandler: class {
    release = wsman.release
    constructor(...args: any[]) {
      wsman.handlerCreated(...args)
    }
  }
}))
vi.mock('./DeviceAction.js', () => ({
  DeviceAction: class {
    getPowerState = wsman.getPowerState
    getOSPowerSavingState = wsman.getOSPowerSavingState
  }
}))

describe('PowerStateRefresher', () => {
  const guid = '4c4c4544-004b-4210-8033-b6c04f504633'
  let db: IDB
  let updatePowerStateSpy: any
  let refresher: PowerStateRefresher
  let device: ConnectedDevice

  const connectedDevice = (readyState = 'open'): ConnectedDevice =>
    ({
      ciraSocket: { readyState } as any,
      httpHandler: {} as any,
      username: 'admin',
      password: 'P@ssw0rd',
      tenantId: 'tenantId',
      limiter: new Bottleneck({ maxConcurrent: 1 })
    }) as any

  beforeEach(() => {
    Environment.Config = {
      ...config,
      power_state_cache_enabled: true,
      power_state_refresh_interval: 300,
      power_state_refresh_jitter: 0
    } as any
    updatePowerStateSpy = vi.fn().mockResolvedValue(true)
    db = { devices: { updatePowerState: updatePowerStateSpy } } as any
    // an unlimited limiter so the tests do not depend on config-driven concurrency
    refresher = new PowerStateRefresher(db, new Bottleneck())
    device = connectedDevice()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    Environment.Config = null
  })

  it('should read the device and persist the power state', async () => {
    vi.spyOn(refresher, 'read').mockResolvedValue({ powerState: 4, osPowerSavingState: 2 })
    const debugSpy = vi.spyOn(logger, 'debug')

    const refreshed = await refresher.maybeRefresh(guid, device)

    expect(refreshed).toBe(true)
    expect(updatePowerStateSpy).toHaveBeenCalledTimes(1)
    expect(debugSpy).toHaveBeenCalledWith(
      `${messages.POWER_STATE_REFRESH_UPDATED} for guid : ${guid}. nextEligible in 300 seconds.`
    )
    const [
      calledGuid,
      powerState,
      osPowerSavingState,
      updatedAt,
      tenantId
    ] = updatePowerStateSpy.mock.calls[0]
    expect(calledGuid).toBe(guid)
    expect(powerState).toBe(4)
    expect(osPowerSavingState).toBe(2)
    expect(updatedAt).toBeInstanceOf(Date)
    expect(tenantId).toBe('tenantId')
  })

  it('should log that nothing was written and still schedule the next refresh when no row is updated', async () => {
    vi.spyOn(refresher, 'read').mockResolvedValue({ powerState: 4, osPowerSavingState: 2 })
    updatePowerStateSpy.mockResolvedValue(false)
    const debugSpy = vi.spyOn(logger, 'debug')
    const before = Date.now()

    expect(await refresher.maybeRefresh(guid, device)).toBe(true)

    expect(debugSpy).toHaveBeenCalledWith(
      `${messages.POWER_STATE_REFRESH_NOT_WRITTEN} for guid : ${guid}. nextEligible in 300 seconds.`
    )
    expect(debugSpy).not.toHaveBeenCalledWith(expect.stringContaining(messages.POWER_STATE_REFRESH_UPDATED))
    const entry = refresher.state.get(guid)
    expect(entry.failures).toBe(0)
    expect(entry.nextEligible).toBeGreaterThanOrEqual(before + 300 * 1000)
  })

  it('should timestamp the reading when the device read starts', async () => {
    let release: (value: { powerState: number; osPowerSavingState: number }) => void
    const readSpy = vi.spyOn(refresher, 'read').mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )

    const pending = refresher.maybeRefresh(guid, device)
    await vi.waitFor(() => expect(readSpy).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 10))
    const completedAfter = Date.now()
    release({ powerState: 4, osPowerSavingState: 2 })
    await pending

    const updatedAt = updatePowerStateSpy.mock.calls[0][3] as Date
    expect(updatedAt.getTime()).toBeLessThan(completedAfter)
  })

  it('should not read again while the cached value is still fresh', async () => {
    const readSpy = vi.spyOn(refresher, 'read').mockResolvedValue({ powerState: 4, osPowerSavingState: 0 })

    expect(await refresher.maybeRefresh(guid, device)).toBe(true)
    expect(await refresher.maybeRefresh(guid, device)).toBe(false)
    expect(readSpy).toHaveBeenCalledTimes(1)
  })

  it('should read again once the refresh interval has elapsed', async () => {
    const readSpy = vi.spyOn(refresher, 'read').mockResolvedValue({ powerState: 4, osPowerSavingState: 0 })

    expect(await refresher.maybeRefresh(guid, device)).toBe(true)
    // pretend the cached value aged past power_state_refresh_interval
    refresher.state.get(guid).nextEligible = Date.now() - 1
    expect(await refresher.maybeRefresh(guid, device)).toBe(true)
    expect(readSpy).toHaveBeenCalledTimes(2)
  })

  it('should do nothing when the refresh interval is zero', async () => {
    Environment.Config.power_state_refresh_interval = 0
    const readSpy = vi.spyOn(refresher, 'read')

    expect(await refresher.maybeRefresh(guid, device)).toBe(false)
    expect(readSpy).not.toHaveBeenCalled()
    expect(updatePowerStateSpy).not.toHaveBeenCalled()
  })

  it('should do nothing when the power state cache is disabled', async () => {
    Environment.Config.power_state_cache_enabled = false
    const readSpy = vi.spyOn(refresher, 'read')

    refresher.onConnect(guid)
    expect(refresher.state.has(guid)).toBe(false)
    expect(await refresher.maybeRefresh(guid, device)).toBe(false)
    expect(readSpy).not.toHaveBeenCalled()
    expect(updatePowerStateSpy).not.toHaveBeenCalled()
  })

  it('should skip a device whose CIRA socket is not open', async () => {
    const readSpy = vi.spyOn(refresher, 'read')

    expect(await refresher.maybeRefresh(guid, connectedDevice('closed'))).toBe(false)
    expect(await refresher.maybeRefresh(guid, null)).toBe(false)
    expect(readSpy).not.toHaveBeenCalled()
  })

  it('should not start a second read while one is in flight', async () => {
    let release: (value: any) => void
    const readSpy = vi.spyOn(refresher, 'read').mockReturnValue(new Promise((resolve) => (release = resolve)) as any)

    const first = refresher.maybeRefresh(guid, device)
    const second = await refresher.maybeRefresh(guid, device)
    release({ powerState: 4, osPowerSavingState: 0 })
    await first

    expect(second).toBe(false)
    expect(readSpy).toHaveBeenCalledTimes(1)
  })

  it('should back off and leave the cached value alone when a read fails', async () => {
    vi.spyOn(refresher, 'read').mockRejectedValue(new Error('device did not answer'))

    const refreshed = await refresher.maybeRefresh(guid, device)

    expect(refreshed).toBe(false)
    expect(updatePowerStateSpy).not.toHaveBeenCalled()
    expect(refresher.state.get(guid).failures).toBe(1)
    expect(refresher.state.get(guid).inFlight).toBe(false)
    expect(refresher.state.get(guid).nextEligible).toBeGreaterThan(Date.now())
  })

  it('should suspend refresh until reconnect after a timeout', async () => {
    const readSpy = vi.spyOn(refresher, 'read').mockRejectedValueOnce(new TimeoutError('Timeout'))
    refresher.onConnect(guid)

    expect(await refresher.maybeRefresh(guid, device)).toBe(false)
    expect(refresher.state.get(guid).nextEligible).toBe(Number.POSITIVE_INFINITY)
    expect(await refresher.maybeRefresh(guid, device)).toBe(false)
    expect(readSpy).toHaveBeenCalledTimes(1)

    refresher.onDisconnect(guid)
    refresher.onConnect(guid)
    readSpy.mockResolvedValue({ powerState: 4, osPowerSavingState: 0 })

    expect(await refresher.maybeRefresh(guid, device)).toBe(true)
  })

  describe('after a read times out', () => {
    let settle: { resolve: (value?: unknown) => void; reject: (error: Error) => void }
    let readSpy: any

    beforeEach(() => {
      // the request the device has not answered yet; read() reports it and then times out
      const request = new Promise((resolve, reject) => {
        settle = { resolve, reject }
      })
      readSpy = vi.spyOn(refresher, 'read').mockImplementationOnce(async (_device, onTimeout) => {
        onTimeout(request)
        throw new TimeoutError('Timeout')
      })
      refresher.onConnect(guid)
    })

    it.each(['resolve', 'reject'])('should resume refresh once the timed out request settles (%s)', async (how) => {
      expect(await refresher.maybeRefresh(guid, device)).toBe(false)
      expect(refresher.state.get(guid).nextEligible).toBe(Number.POSITIVE_INFINITY)

      if (how === 'resolve') settle.resolve()
      else settle.reject(new Error('late failure'))
      await new Promise((resolve) => setImmediate(resolve))

      // back on the normal backoff, not straight away
      const entry = refresher.state.get(guid)
      expect(entry.nextEligible).toBeGreaterThan(Date.now())
      expect(entry.nextEligible).toBeLessThanOrEqual(Date.now() + refresher.backoffMs(1))
      expect(readSpy).toHaveBeenCalledTimes(1)
    })

    it('should stay suspended while the timed out request is still running', async () => {
      expect(await refresher.maybeRefresh(guid, device)).toBe(false)
      await new Promise((resolve) => setImmediate(resolve))

      expect(refresher.state.get(guid).nextEligible).toBe(Number.POSITIVE_INFINITY)
      expect(await refresher.maybeRefresh(guid, device)).toBe(false)
      expect(readSpy).toHaveBeenCalledTimes(1)
    })

    it('should not touch a newer connection when the timed out request settles late', async () => {
      expect(await refresher.maybeRefresh(guid, device)).toBe(false)
      refresher.onDisconnect(guid)
      refresher.onConnect(guid)
      const snapshot = { ...refresher.state.get(guid) }

      settle.resolve()
      await new Promise((resolve) => setImmediate(resolve))

      expect(refresher.state.get(guid)).toEqual(snapshot)
    })
  })

  it('should log a failed cache write as a database error without backing off', async () => {
    vi.spyOn(refresher, 'read').mockResolvedValue({ powerState: 4, osPowerSavingState: 2 })
    updatePowerStateSpy.mockRejectedValue(new Error('db is down'))
    const errorSpy = vi.spyOn(logger, 'error')
    const warnSpy = vi.spyOn(logger, 'warn')
    const before = Date.now()

    expect(await refresher.maybeRefresh(guid, device)).toBe(false)

    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(messages.POWER_STATE_CACHE_UPDATE_FAILED))
    expect(warnSpy).not.toHaveBeenCalled()
    const entry = refresher.state.get(guid)
    expect(entry.failures).toBe(0)
    expect(entry.inFlight).toBe(false)
    // the normal interval, not the read failure backoff
    expect(entry.nextEligible).toBeGreaterThanOrEqual(before + 300 * 1000)
    expect(entry.nextEligible).toBeLessThanOrEqual(Date.now() + 300 * 1000)
  })

  it('should grow the backoff with consecutive failures and cap it', () => {
    expect(refresher.backoffMs(1)).toBe(600 * 1000)
    expect(refresher.backoffMs(2)).toBe(1200 * 1000)
    expect(refresher.backoffMs(20)).toBe(19200 * 1000)
  })

  it('should reset the failure count after a successful read', async () => {
    vi.spyOn(refresher, 'read').mockRejectedValueOnce(new Error('device did not answer'))
    await refresher.maybeRefresh(guid, device)
    expect(refresher.state.get(guid).failures).toBe(1)

    vi.spyOn(refresher, 'read').mockResolvedValue({ powerState: 4, osPowerSavingState: 0 })
    refresher.state.get(guid).nextEligible = 0
    await refresher.maybeRefresh(guid, device)

    expect(refresher.state.get(guid).failures).toBe(0)
  })

  it('should seed state on connect and drop it on disconnect', () => {
    refresher.onConnect(guid)
    expect(refresher.state.has(guid)).toBe(true)

    refresher.onDisconnect(guid)
    expect(refresher.state.has(guid)).toBe(false)
  })

  it('should schedule a fresh read after jitter on reconnect without clearing the stored value', async () => {
    Environment.Config.power_state_refresh_jitter = 60
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const readSpy = vi.spyOn(refresher, 'read').mockResolvedValue({ powerState: 2, osPowerSavingState: 2 })

    // the device was read a moment ago on its previous connection, then reconnects
    await refresher.maybeRefresh(guid, device)
    expect(readSpy).toHaveBeenCalledTimes(1)
    refresher.onDisconnect(guid)
    updatePowerStateSpy.mockClear()
    const reconnectedAt = Date.now()
    refresher.onConnect(guid)

    // reconnecting writes nothing: the stored value stays as the last known reading
    expect(updatePowerStateSpy).not.toHaveBeenCalled()
    // the next read is due after the jitter (0.5 * 60 s), not a full refresh interval later
    const dueIn = refresher.state.get(guid).nextEligible - reconnectedAt
    expect(dueIn).toBeGreaterThanOrEqual(30000)
    expect(dueIn).toBeLessThan(Environment.Config.power_state_refresh_interval * 1000)

    // nothing is read before the jitter has passed
    expect(await refresher.maybeRefresh(guid, device)).toBe(false)
    expect(readSpy).toHaveBeenCalledTimes(1)

    // once it has, the device is read again and the stored value is replaced
    refresher.state.get(guid).nextEligible = Date.now() - 1
    expect(await refresher.maybeRefresh(guid, device)).toBe(true)
    expect(readSpy).toHaveBeenCalledTimes(2)
    expect(updatePowerStateSpy).toHaveBeenCalledTimes(1)
  })

  describe('a refresh waiting for a limiter slot', () => {
    const otherGuid = '00000000-0000-0000-0000-000000000001'
    let other: ConnectedDevice
    let releaseOther: (value: { powerState: number; osPowerSavingState: number }) => void
    let otherStarted: Promise<void>
    let readSpy: any
    let warnSpy: any
    let debugSpy: any

    beforeEach(() => {
      // one slot, so the second device has to wait for the first to finish
      refresher = new PowerStateRefresher(db, new Bottleneck({ maxConcurrent: 1 }))
      other = connectedDevice()
      otherStarted = new Promise<void>((resolve) => {
        readSpy = vi.spyOn(refresher, 'read').mockImplementation(async (reading: ConnectedDevice) => {
          if (reading !== other) return { powerState: 4, osPowerSavingState: 2 }
          resolve()
          return await new Promise((resolveRead) => {
            releaseOther = resolveRead
          })
        })
      })
      warnSpy = vi.spyOn(logger, 'warn')
      debugSpy = vi.spyOn(logger, 'debug')
    })

    const readsOf = (target: ConnectedDevice): number => readSpy.mock.calls.filter((call) => call[0] === target).length

    it('should skip the read when the device disconnected while waiting', async () => {
      const running = refresher.maybeRefresh(otherGuid, other)
      const queued = refresher.maybeRefresh(guid, device)
      await otherStarted

      refresher.onDisconnect(guid)
      releaseOther({ powerState: 2, osPowerSavingState: 2 })
      await running

      expect(await queued).toBe(false)
      expect(readsOf(device)).toBe(0)
      expect(updatePowerStateSpy).toHaveBeenCalledTimes(1) // the other device only
      expect(warnSpy).not.toHaveBeenCalled()
      expect(debugSpy).toHaveBeenCalledWith(`${messages.POWER_STATE_REFRESH_SKIPPED_STALE} for guid : ${guid}`)
      expect(refresher.state.has(guid)).toBe(false)
    })

    it('should skip the read when the device reconnected while waiting', async () => {
      const running = refresher.maybeRefresh(otherGuid, other)
      const queued = refresher.maybeRefresh(guid, device)
      await otherStarted

      refresher.onDisconnect(guid)
      refresher.onConnect(guid)
      const newEntry = { ...refresher.state.get(guid) }
      releaseOther({ powerState: 2, osPowerSavingState: 2 })
      await running

      expect(await queued).toBe(false)
      expect(readsOf(device)).toBe(0)
      expect(warnSpy).not.toHaveBeenCalled()
      // the new connection's schedule is left exactly as it was seeded
      expect(refresher.state.get(guid)).toEqual(newEntry)
    })

    it('should skip the read when the socket closed without a disconnect event', async () => {
      const running = refresher.maybeRefresh(otherGuid, other)
      const queued = refresher.maybeRefresh(guid, device)
      await otherStarted
      ;(device.ciraSocket as any).readyState = 'closed'
      releaseOther({ powerState: 2, osPowerSavingState: 2 })
      await running

      expect(await queued).toBe(false)
      expect(readsOf(device)).toBe(0)
      expect(warnSpy).not.toHaveBeenCalled()
      expect(debugSpy).toHaveBeenCalledWith(`${messages.POWER_STATE_REFRESH_SKIPPED_STALE} for guid : ${guid}`)
      // not a read failure: no backoff, and the entry is free for the next offer
      const entry = refresher.state.get(guid)
      expect(entry.failures).toBe(0)
      expect(entry.inFlight).toBe(false)
    })

    it('should read as usual when the device is still connected once a slot is free', async () => {
      const running = refresher.maybeRefresh(otherGuid, other)
      const queued = refresher.maybeRefresh(guid, device)
      await otherStarted
      expect(readsOf(device)).toBe(0)

      releaseOther({ powerState: 2, osPowerSavingState: 2 })
      await running

      expect(await queued).toBe(true)
      expect(readsOf(device)).toBe(1)
      expect(updatePowerStateSpy).toHaveBeenCalledWith(guid, 4, 2, expect.any(Date), 'tenantId')
      expect(warnSpy).not.toHaveBeenCalled()
    })
  })

  it('should not seed state on connect when refresh is disabled', () => {
    Environment.Config.power_state_refresh_interval = 0
    refresher.onConnect(guid)
    expect(refresher.state.has(guid)).toBe(false)
  })

  it.each([false, true])('should discard an old refresh after disconnect (reconnect: %s)', async (reconnect) => {
    let release: (value: { powerState: number; osPowerSavingState: number }) => void
    const reading = new Promise<{ powerState: number; osPowerSavingState: number }>((resolve) => {
      release = resolve
    })
    let markStarted: () => void
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const readSpy = vi.spyOn(refresher, 'read').mockImplementation(() => {
      markStarted()
      return reading
    })
    const debugSpy = vi.spyOn(logger, 'debug')
    const pending = refresher.maybeRefresh(guid, device)

    // disconnect only once the read is running, so its completion is what gets discarded
    await started
    refresher.onDisconnect(guid)
    if (reconnect) {
      Environment.Config.power_state_refresh_jitter = 60
      vi.spyOn(Math, 'random').mockReturnValue(0.5)
      refresher.onConnect(guid)
    }
    const newEntry = refresher.state.get(guid)
    const snapshot = newEntry == null ? undefined : { ...newEntry }
    release({ powerState: 4, osPowerSavingState: 0 })

    expect(await pending).toBe(false)
    expect(readSpy).toHaveBeenCalledTimes(1)
    expect(updatePowerStateSpy).not.toHaveBeenCalled()
    expect(debugSpy).toHaveBeenCalledWith(`${messages.POWER_STATE_REFRESH_SKIPPED_STALE} for guid : ${guid}`)
    expect(refresher.state.get(guid)).toBe(newEntry)
    expect(refresher.state.get(guid)).toEqual(snapshot)
  })

  it('should not restore disconnected state when an old refresh fails', async () => {
    let reject: (error: Error) => void
    const reading = new Promise<{ powerState: number; osPowerSavingState: number }>((resolve, fail) => {
      reject = fail
    })
    let markStarted: () => void
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    vi.spyOn(refresher, 'read').mockImplementation(() => {
      markStarted()
      return reading
    })
    const pending = refresher.maybeRefresh(guid, device)
    await started
    refresher.onDisconnect(guid)
    reject(new Error('old connection closed'))

    expect(await pending).toBe(false)
    expect(refresher.state.has(guid)).toBe(false)
    expect(updatePowerStateSpy).not.toHaveBeenCalled()
  })

  describe('read', () => {
    const pullResponse = (powerState: any): any => ({
      PullResponse: { Items: { CIM_AssociatedPowerManagementService: { PowerState: powerState } } }
    })

    it('should convert the numeric strings WSMAN returns into numbers', async () => {
      wsman.getPowerState.mockResolvedValue(pullResponse('4'))
      wsman.getOSPowerSavingState.mockResolvedValue({
        Body: { IPS_PowerManagementService: { OSPowerSavingState: '2' } }
      })

      const reading = await refresher.read(device)

      expect(reading).toEqual({ powerState: 4, osPowerSavingState: 2 })
      expect(wsman.release).toHaveBeenCalledTimes(1)
    })

    it('should read with the digest state, credentials and request limiter of the device', async () => {
      wsman.getPowerState.mockResolvedValue(pullResponse('4'))
      wsman.getOSPowerSavingState.mockResolvedValue({ Body: {} })

      await refresher.read(device)

      // shared with REST requests to the same device, so background reads queue behind the same limits
      expect(wsman.handlerCreated).toHaveBeenCalledTimes(1)
      expect(wsman.handlerCreated).toHaveBeenCalledWith(
        device.httpHandler,
        device.username,
        device.password,
        device.limiter
      )
    })

    it('should not release the channel before both reads have finished', async () => {
      const releasedDuringRead: boolean[] = []
      wsman.getPowerState.mockImplementation(async () => {
        releasedDuringRead.push(wsman.release.mock.calls.length > 0)
        return pullResponse('4')
      })
      wsman.getOSPowerSavingState.mockImplementation(async () => {
        releasedDuringRead.push(wsman.release.mock.calls.length > 0)
        return { Body: { IPS_PowerManagementService: { OSPowerSavingState: '2' } } }
      })

      await refresher.read(device)

      expect(releasedDuringRead).toEqual([false, false])
      expect(wsman.release).toHaveBeenCalledTimes(1)
    })

    it('should default the OS power saving state to 0 when that read fails', async () => {
      wsman.getPowerState.mockResolvedValue(pullResponse('4'))
      wsman.getOSPowerSavingState.mockRejectedValue(new Error('not supported'))

      const reading = await refresher.read(device)

      expect(reading).toEqual({ powerState: 4, osPowerSavingState: 0 })
      expect(wsman.release).toHaveBeenCalledTimes(1)
    })

    it('should propagate an OS power saving state timeout', async () => {
      wsman.getPowerState.mockResolvedValue(pullResponse('4'))
      wsman.getOSPowerSavingState.mockRejectedValue(new TimeoutError('Timeout'))

      await expect(refresher.read(device)).rejects.toBeInstanceOf(TimeoutError)
      expect(wsman.release).toHaveBeenCalledTimes(1)
    })

    it('should release the channel when the power state read times out', async () => {
      wsman.getPowerState.mockRejectedValue(new TimeoutError('Timeout'))

      await expect(refresher.read(device)).rejects.toBeInstanceOf(TimeoutError)
      expect(wsman.getOSPowerSavingState).not.toHaveBeenCalled()
      expect(wsman.release).toHaveBeenCalledTimes(1)
    })

    it('should release the channel when the power state read throws', async () => {
      wsman.getPowerState.mockRejectedValue(new Error('device did not answer'))

      await expect(refresher.read(device)).rejects.toThrow('device did not answer')
      expect(wsman.release).toHaveBeenCalledTimes(1)
    })

    it('should throw when the device returns no power state', async () => {
      wsman.getPowerState.mockResolvedValue(pullResponse(null))
      wsman.getOSPowerSavingState.mockResolvedValue({ Body: {} })

      await expect(refresher.read(device)).rejects.toThrow()
      expect(wsman.release).toHaveBeenCalledTimes(1)
    })
  })

  it('should jitter the first read so reconnects do not synchronise', () => {
    Environment.Config.power_state_refresh_jitter = 60
    vi.spyOn(Math, 'random').mockReturnValue(0.5)

    refresher.onConnect(guid)

    // 0.5 * 60s = 30s from now
    const delay = refresher.state.get(guid).nextEligible - Date.now()
    expect(delay).toBeGreaterThan(29000)
    expect(delay).toBeLessThanOrEqual(30000)
  })
})
