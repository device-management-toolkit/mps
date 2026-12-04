/*********************************************************************
 * Copyright (c) Intel Corporation 2026
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import Bottleneck from 'bottleneck'
import { logger, messages } from '../logging/index.js'
import { Environment } from '../utils/Environment.js'
import { type IDB } from '../interfaces/IDb.js'
import { operationWithTimeout, TIMEOUT_MS_DEFAULT, TimeoutError } from '../utils/timeoutOpManagement.js'
import { MAX_POWER_STATE_REFRESH_INTERVAL } from '../utils/constants.js'
import { ReleasableCIRAHandler } from './ReleasableCIRAHandler.js'
import { DeviceAction } from './DeviceAction.js'
import { type ConnectedDevice } from './ConnectedDevice.js'

interface RefreshState {
  nextEligible: number
  failures: number
  inFlight: boolean
}

/**
 * @description Keeps the cached power state on the devices table reasonably fresh.
 * Each CIRA keepalive offers a device for refresh, but a read only happens once the
 * cached value is older than power_state_refresh_interval. The gate is in memory so
 * the heartbeat path stays off the database.
 */
export class PowerStateRefresher {
  db: IDB
  state: Map<string, RefreshState>
  private limiterInstance: Bottleneck

  constructor(db: IDB, limiter?: Bottleneck) {
    this.db = db
    this.state = new Map<string, RefreshState>()
    this.limiterInstance = limiter
  }

  // built on first use so config does not have to be loaded before MPSServer is constructed
  get limiter(): Bottleneck {
    if (this.limiterInstance == null) {
      this.limiterInstance = new Bottleneck({
        maxConcurrent: Environment.Config.power_state_max_concurrent
      })
    }
    return this.limiterInstance
  }

  get enabled(): boolean {
    return Environment.Config?.power_state_cache_enabled === true && Environment.Config.power_state_refresh_interval > 0
  }

  /**
   * @description Seed a device when its CIRA connection is established. The first read is
   * jittered so a mass reconnect does not put the whole fleet on the wire at once.
   *
   * A reconnect always schedules a fresh read, whatever the age of the stored value: a
   * device often reconnects because its power state changed. The stored value is not
   * cleared; it stays as the last known reading until the fresh one replaces it.
   */
  onConnect(guid: string): void {
    if (!this.enabled) return
    const jitter = Math.floor(Math.random() * Environment.Config.power_state_refresh_jitter * 1000)
    this.state.set(guid, { nextEligible: Date.now() + jitter, failures: 0, inFlight: false })
  }

  onDisconnect(guid: string): void {
    this.state.delete(guid)
  }

  /**
   * @description Offer a device for refresh. Returns true when a read was actually performed.
   */
  async maybeRefresh(guid: string, device: ConnectedDevice): Promise<boolean> {
    if (!this.enabled) return false
    if (device?.ciraSocket?.readyState !== 'open') return false

    const entry = this.state.get(guid) ?? { nextEligible: 0, failures: 0, inFlight: false }
    if (entry.inFlight || Date.now() < entry.nextEligible) return false

    entry.inFlight = true
    this.state.set(guid, entry)
    let timedOutRequest: Promise<unknown> = null
    try {
      const result = await this.limiter.schedule(async () => {
        // The device can disconnect or reconnect while this job waits for a slot. Reading
        // then would hold the slot for a full timeout for a device that has disconnected.
        if (this.state.get(guid) !== entry || device.ciraSocket?.readyState !== 'open') return null
        const readStartedAt = new Date()
        const reading = await this.read(device, (request) => {
          timedOutRequest = request
        })
        return { reading, readStartedAt }
      })
      if (result == null) {
        logger.debug(`${messages.POWER_STATE_REFRESH_SKIPPED_STALE} for guid : ${guid}`)
        return false
      }
      const { reading, readStartedAt } = result
      // A completion from an old connection must not update the cache.
      if (this.state.get(guid) !== entry) {
        logger.debug(`${messages.POWER_STATE_REFRESH_SKIPPED_STALE} for guid : ${guid}`)
        return false
      }
      // The device answered, so the read succeeded whatever happens to the write
      entry.failures = 0
      const interval = Environment.Config.power_state_refresh_interval
      entry.nextEligible = Date.now() + interval * 1000
      let written: boolean
      try {
        written = await this.db.devices.updatePowerState(
          guid,
          reading.powerState,
          reading.osPowerSavingState,
          readStartedAt,
          device.tenantId
        )
      } catch (error) {
        // a database failure is not a device read failure: no backoff, try again next interval
        logger.error(`${messages.POWER_STATE_CACHE_UPDATE_FAILED} for guid : ${guid}. ${error}`)
        return false
      }
      // false means no row matched or a newer reading is already cached; neither is a
      // read failure, so the next refresh is scheduled the same way and only the log differs
      const outcome = written ? messages.POWER_STATE_REFRESH_UPDATED : messages.POWER_STATE_REFRESH_NOT_WRITTEN
      logger.debug(`${outcome} for guid : ${guid}. nextEligible in ${interval} seconds.`)
      return true
    } catch (error) {
      // leave the cached value alone; its timestamp is what tells callers it went stale
      entry.failures++
      if (error instanceof TimeoutError) {
        // operationWithTimeout cannot cancel the underlying WSMAN request, and that request
        // keeps a per-device limiter slot until it settles. Retrying before then could
        // consume every slot, so background reads stop until the request settles or a
        // reconnect creates a fresh entry.
        entry.nextEligible = Number.POSITIVE_INFINITY
        logger.warn(`${messages.POWER_STATE_REFRESH_SUSPENDED} for guid : ${guid}. ${error}`)
        const resume = (): void => {
          if (this.state.get(guid) !== entry) return
          entry.nextEligible = Date.now() + this.backoffMs(entry.failures)
          logger.debug(`${messages.POWER_STATE_REFRESH_RESUMED} for guid : ${guid}`)
        }
        timedOutRequest?.then(resume, resume)
      } else {
        entry.nextEligible = Date.now() + this.backoffMs(entry.failures)
        logger.warn(`${messages.POWER_STATE_REQUEST_FAILED} for guid : ${guid}. ${error}`)
      }
      return false
    } finally {
      entry.inFlight = false
    }
  }

  /**
   * @description Read power state and OS power saving state from a connected device.
   * OS power saving state is best effort, matching GET /amt/power/state/:guid.
   * onTimeout is given the request that timed out, which is still running on the device.
   */
  async read(
    device: ConnectedDevice,
    onTimeout?: (request: Promise<unknown>) => void
  ): Promise<{ powerState: number; osPowerSavingState: number }> {
    // A background read has no HTTP response to trigger WebServer.afterResponse, so it
    // releases its own CIRA channel when it is done.
    const ciraHandler = new ReleasableCIRAHandler(device.httpHandler, device.username, device.password, device.limiter)
    const deviceAction = new DeviceAction(ciraHandler, device.ciraSocket)
    const withTimeout = async <T>(request: Promise<T>): Promise<T> => {
      try {
        return await operationWithTimeout(request, TIMEOUT_MS_DEFAULT)
      } catch (error) {
        if (error instanceof TimeoutError) onTimeout?.(request)
        throw error
      }
    }

    try {
      const response = await withTimeout(deviceAction.getPowerState())
      const rawPowerState = response?.PullResponse?.Items?.CIM_AssociatedPowerManagementService?.PowerState
      if (rawPowerState == null) {
        throw new Error(messages.ENUMERATION_RESPONSE_NULL)
      }

      let osPowerSavingState = 0
      try {
        const osResponse = await withTimeout(deviceAction.getOSPowerSavingState())
        const rawOsPowerSavingState = osResponse?.Body?.IPS_PowerManagementService?.OSPowerSavingState
        if (rawOsPowerSavingState != null) {
          osPowerSavingState = Number(rawOsPowerSavingState)
        }
      } catch (error) {
        // A timeout still leaves the underlying request occupying a per-device limiter
        // slot. Propagate it so maybeRefresh suspends background reads for this connection.
        if (error instanceof TimeoutError) throw error
        logger.silly(`${messages.OS_POWER_SAVING_STATE_GET_FAILED} : ${error}`)
      }

      // WSMAN returns these as numeric strings
      return { powerState: Number(rawPowerState), osPowerSavingState }
    } finally {
      ciraHandler.release()
    }
  }

  backoffMs(failures: number): number {
    const interval = Environment.Config.power_state_refresh_interval
    const backoff = interval * Math.pow(2, Math.min(failures, 6))
    return Math.min(backoff, MAX_POWER_STATE_REFRESH_INTERVAL) * 1000
  }
}
