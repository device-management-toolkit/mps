/*********************************************************************
 * Copyright (c) Intel Corporation 2026
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { type Request } from 'express'
import { DeviceAction } from '../amt/DeviceAction.js'
import { ReleasableCIRAHandler } from '../amt/ReleasableCIRAHandler.js'
import { type Device } from '../models/models.js'
import { logger, messages } from '../logging/index.js'
import { Environment } from './Environment.js'
import { operationWithTimeout, TIMEOUT_MS_DEFAULT } from './timeoutOpManagement.js'

// Values cached while the feature was on stay in the devices table after it is turned
// off and are no longer refreshed. Report them as null so device responses never carry a
// stale reading. The stored values are left alone and reappear if the flag is turned on.
export function hideCachedPowerStateWhenDisabled<T extends Device>(device: T): T {
  if (device == null || Environment.Config?.power_state_cache_enabled === true) return device
  return { ...device, powerState: null, osPowerSavingState: null, powerStateUpdatedAt: null }
}

// write a live reading through to the cached power state; never throws.
// A no-op when power_state_cache_enabled is off.
export async function cachePowerState(
  req: Request,
  guid: string,
  powerState: number,
  osPowerSavingState: number,
  readStartedAt: Date
): Promise<void> {
  if (Environment.Config?.power_state_cache_enabled !== true) return
  try {
    await req.db.devices.updatePowerState(guid, powerState, osPowerSavingState, readStartedAt, req.tenantId)
  } catch (error) {
    logger.warn(`${messages.POWER_STATE_CACHE_UPDATE_FAILED} for guid : ${guid}. ${error}`)
  }
}

// read the device's current power state and cache it; used after a power action.
// Skips the device read entirely when power_state_cache_enabled is off.
export async function refreshCachedPowerState(req: Request, guid: string): Promise<void> {
  if (Environment.Config?.power_state_cache_enabled !== true) return
  // This runs after the HTTP response has been sent, which is when WebServer.afterResponse
  // closes the request's CIRA channel. Read on a channel of our own so that close cannot
  // cut the read short, and release it ourselves when the read is done.
  let ciraHandler: ReleasableCIRAHandler
  try {
    // set up inside the try: nothing may throw to the route once the response has gone out
    const { ciraHandler: requestHandler, ciraSocket } = req.deviceAction
    ciraHandler = new ReleasableCIRAHandler(
      requestHandler.httpHandler,
      requestHandler.username,
      requestHandler.password,
      requestHandler.limiter
    )
    const deviceAction = new DeviceAction(ciraHandler, ciraSocket)
    const readStartedAt = new Date()
    const response = await operationWithTimeout(deviceAction.getPowerState(), TIMEOUT_MS_DEFAULT)
    const rawPowerState = response?.PullResponse?.Items?.CIM_AssociatedPowerManagementService?.PowerState
    if (rawPowerState == null) {
      logger.warn(
        `${messages.POWER_STATE_CACHE_UPDATE_FAILED} for guid : ${guid}. ${messages.POWER_STATE_REQUEST_FAILED}`
      )
      return
    }

    let osPowerSavingState = 0
    try {
      const osResponse = await operationWithTimeout(deviceAction.getOSPowerSavingState(), TIMEOUT_MS_DEFAULT)
      const rawOsPowerSavingState = osResponse?.Body?.IPS_PowerManagementService?.OSPowerSavingState
      if (rawOsPowerSavingState != null) {
        osPowerSavingState = Number(rawOsPowerSavingState)
      }
    } catch (error) {
      logger.silly(`${messages.OS_POWER_SAVING_STATE_GET_FAILED} : ${error}`)
    }

    await cachePowerState(req, guid, Number(rawPowerState), osPowerSavingState, readStartedAt)
  } catch (error) {
    logger.warn(`${messages.POWER_STATE_CACHE_UPDATE_FAILED} for guid : ${guid}. ${error}`)
  } finally {
    ciraHandler?.release()
  }
}
