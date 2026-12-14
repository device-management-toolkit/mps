/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { type Response, type Request } from 'express'
import { logger, messages } from '../../logging/index.js'
import { ErrorResponse } from '../../utils/amtHelper.js'
import { MqttProvider } from '../../utils/MqttProvider.js'
import { MPSValidationError } from '../../utils/MPSValidationError.js'
import {
  PLATFORM_ERASE_ALL_SSDS,
  PLATFORM_ERASE_TPM_CLEAR,
  PLATFORM_ERASE_CSME_UNCONFIGURE,
  PLATFORM_ERASE_BIOS_TO_EOM
} from './rpeConstants.js'

export async function sendRPE(req: Request<{ guid: string }>, res: Response): Promise<void> {
  try {
    const guid: string = req.params.guid

    const { secureEraseAllSSDs, ssdPassword, psid, tpmClear, restoreBIOSToEOM, unconfigureCSME } = req.body
    const mask =
      (secureEraseAllSSDs ? PLATFORM_ERASE_ALL_SSDS : 0) |
      (tpmClear ? PLATFORM_ERASE_TPM_CLEAR : 0) |
      (restoreBIOSToEOM ? PLATFORM_ERASE_BIOS_TO_EOM : 0) |
      (unconfigureCSME ? PLATFORM_ERASE_CSME_UNCONFIGURE : 0)

    MqttProvider.publishEvent('request', ['AMT_BootSettingData'], messages.AMT_FEATURES_SET_REQUESTED, guid)

    const bootCaps = await req.deviceAction.getBootCapabilities()
    const capabilities = bootCaps.Body?.AMT_BootCapabilities
    const platformEraseCaps = Number(capabilities?.PlatformErase ?? 0)
    const configurationDataReset = capabilities?.ConfigurationDataReset

    if (platformEraseCaps === 0 && configurationDataReset !== true && String(configurationDataReset) !== 'true') {
      throw new MPSValidationError('Device does not support Remote Platform Erase', 400)
    }

    if (mask === 0) {
      throw new MPSValidationError('At least one erase option must be enabled', 400)
    }

    await req.deviceAction.sendRPE(mask, secureEraseAllSSDs === true ? { ssdPassword, psid } : {})

    MqttProvider.publishEvent('success', ['AMT_BootSettingData'], messages.AMT_FEATURES_SET_SUCCESS, guid)
    res.status(200).json({ status: 'success' }).end()
  } catch (error) {
    logger.error(`sendRPE failed: ${error}`)
    if (error instanceof MPSValidationError) {
      res.status(error.status ?? 400).json(ErrorResponse(error.status ?? 400, error.message))
    } else {
      MqttProvider.publishEvent('fail', ['AMT_BootSettingData'], messages.INTERNAL_SERVICE_ERROR)
      res.status(500).json(ErrorResponse(500, messages.AMT_FEATURES_SET_EXCEPTION)).end()
    }
  }
}
