/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { ErrorResponse } from '../../utils/amtHelper.js'
import { MqttProvider } from '../../utils/MqttProvider.js'
import { sendRPE } from './sendRPE.js'
import { createSpyObj } from '../../test/helper/vitest.js'
import { DeviceAction } from '../../amt/DeviceAction.js'
import { CIRAHandler } from '../../amt/CIRAHandler.js'
import { HttpHandler } from '../../amt/HttpHandler.js'
import { messages } from '../../logging/index.js'
import { vi, type MockInstance } from 'vitest'

import { PLATFORM_ERASE_ALL_SSDS } from './rpeConstants.js'

describe('Send Remote Erase', () => {
  let req: any
  let resSpy: any
  let mqttSpy: MockInstance
  let bootCapsSpy: MockInstance
  let sendEraseSpy: MockInstance
  let device: DeviceAction

  beforeEach(() => {
    const handler = new CIRAHandler(new HttpHandler(), 'admin', 'P@ssw0rd')
    device = new DeviceAction(handler, null)
    req = {
      params: { guid: '4c4c4544-004b-4210-8033-b6c04f504633' },
      body: { secureEraseAllSSDs: true, tpmClear: false, restoreBIOSToEOM: false, unconfigureCSME: false },
      deviceAction: device
    }
    resSpy = createSpyObj('Response', [
      'status',
      'json',
      'end',
      'send'
    ])
    resSpy.status.mockReturnThis()
    resSpy.json.mockReturnThis()
    resSpy.send.mockReturnThis()

    mqttSpy = vi.spyOn(MqttProvider, 'publishEvent')
    bootCapsSpy = vi.spyOn(device, 'getBootCapabilities')
    sendEraseSpy = vi.spyOn(device, 'sendRPE')
  })

  it('should send remote erase when device supports the requested mask', async () => {
    req.body.ssdPassword = 'mypassword'
    bootCapsSpy.mockResolvedValue({ Body: { AMT_BootCapabilities: { PlatformErase: 0x44 } } })
    sendEraseSpy.mockResolvedValue(undefined)

    await sendRPE(req, resSpy)
    expect(sendEraseSpy).toHaveBeenCalledWith(PLATFORM_ERASE_ALL_SSDS, { ssdPassword: 'mypassword', psid: undefined })
    expect(resSpy.status).toHaveBeenCalledWith(200)
    expect(resSpy.json).toHaveBeenCalledWith({ status: 'success' })
  })

  it('should reject a zero mask', async () => {
    req.body = { secureEraseAllSSDs: false, tpmClear: false, restoreBIOSToEOM: false, unconfigureCSME: false }
    bootCapsSpy.mockResolvedValue({ Body: { AMT_BootCapabilities: { PlatformErase: 0x44 } } })
    sendEraseSpy.mockResolvedValue(undefined)

    await sendRPE(req, resSpy)
    expect(sendEraseSpy).not.toHaveBeenCalled()
    expect(resSpy.status).toHaveBeenCalledWith(400)
  })

  it('should return 400 when device does not support platform erase', async () => {
    bootCapsSpy.mockResolvedValue({ Body: { AMT_BootCapabilities: { PlatformErase: 0 } } })

    await sendRPE(req, resSpy)
    expect(sendEraseSpy).not.toHaveBeenCalled()
    expect(resSpy.status).toHaveBeenCalledWith(400)
    expect(resSpy.json).toHaveBeenCalledWith(ErrorResponse(400, 'Device does not support Remote Platform Erase'))
  })

  it.each([
    { options: { tpmClear: true }, mask: 0x40 },
    { options: { unconfigureCSME: true }, mask: 0x10000 }
  ])('should ignore credentials without SSD erase: $options', async ({ options, mask }) => {
    req.body = { ...options, ssdPassword: 'p'.repeat(65), psid: 's'.repeat(65) }
    bootCapsSpy.mockResolvedValue({ Body: { AMT_BootCapabilities: { PlatformErase: mask } } })
    sendEraseSpy.mockResolvedValue(undefined)

    await sendRPE(req, resSpy)

    expect(sendEraseSpy).toHaveBeenCalledWith(mask, {})
    expect(resSpy.status).toHaveBeenCalledWith(200)
  })

  it('does not reject options the device does not report', async () => {
    req.body = { secureEraseAllSSDs: false, tpmClear: true, restoreBIOSToEOM: false, unconfigureCSME: false }
    bootCapsSpy.mockResolvedValue({ Body: { AMT_BootCapabilities: { PlatformErase: 0x4 } } })

    sendEraseSpy.mockResolvedValue(undefined)
    await sendRPE(req, resSpy)
    expect(sendEraseSpy).toHaveBeenCalledWith(0x40, {})
    expect(resSpy.status).toHaveBeenCalledWith(200)
  })

  it('should send combined CSME and hardware erase when device supports all requested bits', async () => {
    req.body = { secureEraseAllSSDs: true, tpmClear: false, restoreBIOSToEOM: false, unconfigureCSME: true }
    bootCapsSpy.mockResolvedValue({ Body: { AMT_BootCapabilities: { PlatformErase: 0x10004 } } })
    sendEraseSpy.mockResolvedValue(undefined)

    await sendRPE(req, resSpy)
    expect(sendEraseSpy).toHaveBeenCalledWith(0x10004, { ssdPassword: undefined, psid: undefined })
    expect(resSpy.status).toHaveBeenCalledWith(200)
  })

  it('should send combined requests without checking individual capability bits', async () => {
    req.body = { secureEraseAllSSDs: true, tpmClear: false, restoreBIOSToEOM: false, unconfigureCSME: true }
    bootCapsSpy.mockResolvedValue({ Body: { AMT_BootCapabilities: { PlatformErase: PLATFORM_ERASE_ALL_SSDS } } })

    sendEraseSpy.mockResolvedValue(undefined)
    await sendRPE(req, resSpy)
    expect(sendEraseSpy).toHaveBeenCalledWith(0x10004, { ssdPassword: undefined, psid: undefined })
    expect(resSpy.status).toHaveBeenCalledWith(200)
  })

  it.each([true, 'true'])('should accept CSME reset capability %s without platform erase', async (capability) => {
    req.body = { unconfigureCSME: true }
    bootCapsSpy.mockResolvedValue({
      Body: { AMT_BootCapabilities: { PlatformErase: '0', ConfigurationDataReset: capability } }
    })
    sendEraseSpy.mockResolvedValue(undefined)

    await sendRPE(req, resSpy)

    expect(sendEraseSpy).toHaveBeenCalledWith(0x10000, {})
    expect(resSpy.status).toHaveBeenCalledWith(200)
  })

  it('should reject a device with no capabilities when WSMAN reports false as a string', async () => {
    bootCapsSpy.mockResolvedValue({
      Body: { AMT_BootCapabilities: { PlatformErase: '0', ConfigurationDataReset: 'false' } }
    })

    await sendRPE(req, resSpy)

    expect(sendEraseSpy).not.toHaveBeenCalled()
    expect(resSpy.status).toHaveBeenCalledWith(400)
  })

  it('should return 500 on unexpected error', async () => {
    bootCapsSpy.mockRejectedValue(new Error('AMT error'))

    await sendRPE(req, resSpy)
    expect(resSpy.status).toHaveBeenCalledWith(500)
    expect(resSpy.json).toHaveBeenCalledWith(ErrorResponse(500, messages.AMT_FEATURES_SET_EXCEPTION))
  })

  it.each([
    { field: 'ssdPassword', value: 'p'.repeat(65), message: 'SSD master password must not exceed 64 bytes' },
    { field: 'psid', value: '\u00e9'.repeat(33), message: 'PSID must not exceed 64 bytes' }
  ])('should return 400 for an oversized $field rejected by DeviceAction', async ({ field, value, message }) => {
    req.body[field] = value
    bootCapsSpy.mockResolvedValue({ Body: { AMT_BootCapabilities: { PlatformErase: PLATFORM_ERASE_ALL_SSDS } } })

    await sendRPE(req, resSpy)

    expect(sendEraseSpy).toHaveBeenCalledWith(PLATFORM_ERASE_ALL_SSDS, {
      ssdPassword: req.body.ssdPassword,
      psid: req.body.psid
    })
    expect(resSpy.status).toHaveBeenCalledWith(400)
    expect(resSpy.json).toHaveBeenCalledWith(ErrorResponse(400, message))
  })

  it('should forward both SSD credentials', async () => {
    req.body.ssdPassword = 'master-password'
    req.body.psid = 'drive-psid'
    bootCapsSpy.mockResolvedValue({ Body: { AMT_BootCapabilities: { PlatformErase: 0x4 } } })
    sendEraseSpy.mockResolvedValue(undefined)

    await sendRPE(req, resSpy)

    expect(sendEraseSpy).toHaveBeenCalledWith(PLATFORM_ERASE_ALL_SSDS, {
      ssdPassword: 'master-password',
      psid: 'drive-psid'
    })
    expect(resSpy.status).toHaveBeenCalledWith(200)
  })
})
