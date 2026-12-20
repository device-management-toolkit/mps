/*********************************************************************
 * Copyright (c) Intel Corporation 2026
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { type Request, type Response } from 'express'
import { logger, messages } from '../../logging/index.js'
import { ErrorResponse } from '../../utils/amtHelper.js'
import { MqttProvider } from '../../utils/MqttProvider.js'

export interface RemoteEraseStatus {
  status: 'pending' | 'succeeded' | 'failed' | 'unknown'
  message: string
  biosStatus?: number
  biosDetail?: number
}

export async function getRemoteEraseStatus(req: Request<{ guid: string }>, res: Response): Promise<void> {
  try {
    const guid: string = req.params.guid
    MqttProvider.publishEvent('request', ['AMT_BootSettingData'], messages.REMOTE_ERASE_STATUS_REQUESTED, guid)

    const result = await req.deviceAction.getBootOptions()
    if (result?.AMT_BootSettingData == null) {
      throw new Error('AMT_BootSettingData response is missing')
    }
    const status = parseBIOSLastStatus(result.AMT_BootSettingData.BIOSLastStatus)

    MqttProvider.publishEvent('success', ['AMT_BootSettingData'], messages.REMOTE_ERASE_STATUS_SUCCESS, guid)
    res.status(200).json(status).end()
  } catch (error) {
    logger.error(`${messages.REMOTE_ERASE_STATUS_EXCEPTION} : ${error}`)
    MqttProvider.publishEvent('fail', ['AMT_BootSettingData'], messages.INTERNAL_SERVICE_ERROR, req.params.guid)
    res.status(500).json(ErrorResponse(500, messages.REMOTE_ERASE_STATUS_EXCEPTION)).end()
  }
}

export function parseBIOSLastStatus(value: unknown): RemoteEraseStatus {
  const result: RemoteEraseStatus = { status: 'unknown', message: 'BIOS erase outcome is unconfirmed.' }
  if (Array.isArray(value)) {
    const [rawStatus, rawDetail] = value
    const status = parseStatusCode(rawStatus)
    const detail = parseStatusCode(rawDetail)
    if (status !== undefined) result.biosStatus = status
    if (detail !== undefined) result.biosDetail = detail
    if (value.length < 2) return result
    switch (status) {
      case 0:
        if (detail === 0) {
          result.status = 'succeeded'
          result.message =
            'BIOS reported the last boot completed without error. This does not confirm completion of the current erase request.'
        }
        break
      case 1:
        result.status = 'pending'
        result.message = 'Waiting for the BIOS erase result.'
        break
      case 2:
        result.message = 'BIOS status has not been updated. Completion of the requested erase is unconfirmed.'
        break
      case 0xffff:
        result.status = 'failed'
        switch (detail) {
          case 1:
            result.message = 'BIOS erase failed: general drive failure.'
            break
          case 2:
            result.message = 'BIOS erase failed: drive password/authentication failure.'
            break
          case 3:
            result.message = 'BIOS erase failed: feature is not supported.'
            break
          default:
            result.message = 'BIOS reported that the erase failed.'
        }
    }
  }
  return result
}

function parseStatusCode(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined
  if (typeof value === 'string' && value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}
