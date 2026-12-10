/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { vi, type MockInstance } from 'vitest'
import { MqttProvider } from '../../utils/MqttProvider.js'
import { createSpyObj } from '../../test/helper/vitest.js'
import { setAMTFeatures } from './setAMTFeatures.js'
import { AMT_REDIRECTION_SERVICE_ENABLE_STATE } from '@device-management-toolkit/wsman-messages/models/common.js'
import { DeviceAction } from '../../amt/DeviceAction.js'
import { CIRAHandler } from '../../amt/CIRAHandler.js'
import { HttpHandler } from '../../amt/HttpHandler.js'
describe('set amt features', () => {
  let resSpy
  let req
  let redirectionSpy: MockInstance
  let optInServiceSpy: MockInstance
  let kvmRedirectionSpy: MockInstance
  let setRedirectionServiceSpy: MockInstance
  let setKvmRedirectionSapSpy: MockInstance
  let putRedirectionServiceSpy: MockInstance
  let putIpsOptInServiceSpy: MockInstance
  let bootServiceStateChangeSpy: MockInstance
  let getBootOptionsSpy: MockInstance
  let getOCRDataSpy: MockInstance
  let mqttSpy: MockInstance

  beforeEach(() => {
    const handler = new CIRAHandler(new HttpHandler(), 'admin', 'P@ssw0rd')
    const device = new DeviceAction(handler, null)
    resSpy = createSpyObj('Response', [
      'status',
      'json',
      'end',
      'send'
    ])
    req = {
      params: {
        guid: '4c4c4544-004b-4210-8033-b6c04f504633'
      },
      body: {
        userConsent: 'all',
        enableSOL: true,
        enableIDER: false,
        enableKVM: true,
        ocr: false
      },
      deviceAction: device
    }
    resSpy.status.mockReturnThis()
    resSpy.json.mockReturnThis()
    resSpy.send.mockReturnThis()

    redirectionSpy = vi.spyOn(device, 'getRedirectionService')
    optInServiceSpy = vi.spyOn(device, 'getIpsOptInService')
    kvmRedirectionSpy = vi.spyOn(device, 'getKvmRedirectionSap')
    setRedirectionServiceSpy = vi.spyOn(device, 'setRedirectionService')
    setKvmRedirectionSapSpy = vi.spyOn(device, 'setKvmRedirectionSap')
    putRedirectionServiceSpy = vi.spyOn(device, 'putRedirectionService')
    putIpsOptInServiceSpy = vi.spyOn(device, 'putIpsOptInService')
    bootServiceStateChangeSpy = vi.spyOn(device, 'BootServiceStateChange')
    getBootOptionsSpy = vi.spyOn(device, 'getBootOptions')
    getOCRDataSpy = vi.spyOn(device, 'getOCRData')

    mqttSpy = vi.spyOn(MqttProvider, 'publishEvent')

    redirectionSpy.mockResolvedValue({
      AMT_RedirectionService: { EnabledState: AMT_REDIRECTION_SERVICE_ENABLE_STATE.Enabled, ListenerEnabled: 'true' }
    })
    optInServiceSpy.mockResolvedValue({ IPS_OptInService: { OptInRequired: 4294967295 } })
    kvmRedirectionSpy.mockResolvedValue({
      CIM_KVMRedirectionSAP: {
        RequestedState: 2,
        EnabledState: 2
      }
    })
    setRedirectionServiceSpy.mockResolvedValue({})
    setKvmRedirectionSapSpy.mockResolvedValue({})
    putIpsOptInServiceSpy.mockResolvedValue({})
    putRedirectionServiceSpy.mockResolvedValue({})
    bootServiceStateChangeSpy.mockResolvedValue({})
    getBootOptionsSpy.mockResolvedValue({ AMT_BootSettingData: { RPE: false } })
    getOCRDataSpy.mockResolvedValue({ bootService: { CIM_BootService: { EnabledState: 32768 } } })
  })

  it('should set amt features - no change', async () => {
    await setAMTFeatures(req, resSpy)
    expect(resSpy.status).toHaveBeenCalledWith(200)
    expect(resSpy.json).toHaveBeenCalled()
    expect(mqttSpy).toHaveBeenCalled()
    expect(putIpsOptInServiceSpy).not.toHaveBeenCalled()
    expect(setRedirectionServiceSpy).not.toHaveBeenCalled()
    expect(setKvmRedirectionSapSpy).not.toHaveBeenCalled()
    expect(putRedirectionServiceSpy).not.toHaveBeenCalled()
    expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32768)
  })

  it('should set amt features - change user consent from all to kvm', async () => {
    req.body.userConsent = 'kvm'
    await setAMTFeatures(req, resSpy)
    expect(resSpy.status).toHaveBeenCalledWith(200)
    expect(resSpy.json).toHaveBeenCalled()
    expect(mqttSpy).toHaveBeenCalled()
    expect(putRedirectionServiceSpy).not.toHaveBeenCalled()
    expect(setRedirectionServiceSpy).not.toHaveBeenCalled()
    expect(setKvmRedirectionSapSpy).not.toHaveBeenCalled()
    expect(putIpsOptInServiceSpy).toHaveBeenCalled()
    expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32768)
  })

  it('should set amt features - disable KVM', async () => {
    req.body.enableKVM = false

    await setAMTFeatures(req, resSpy)
    expect(resSpy.status).toHaveBeenCalledWith(200)
    expect(resSpy.json).toHaveBeenCalled()
    expect(mqttSpy).toHaveBeenCalled()
    expect(putRedirectionServiceSpy).toHaveBeenCalled()
    expect(setRedirectionServiceSpy).toHaveBeenCalledWith(32770)
    expect(setKvmRedirectionSapSpy).toHaveBeenCalledWith(AMT_REDIRECTION_SERVICE_ENABLE_STATE.Disabled)
    expect(putIpsOptInServiceSpy).not.toHaveBeenCalled()
    expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32768)
  })

  it('should set amt features - disable SOL', async () => {
    req.body.enableSOL = false

    await setAMTFeatures(req, resSpy)
    expect(resSpy.status).toHaveBeenCalledWith(200)
    expect(resSpy.json).toHaveBeenCalled()
    expect(mqttSpy).toHaveBeenCalled()
    expect(putRedirectionServiceSpy).toHaveBeenCalled()
    expect(setRedirectionServiceSpy).toHaveBeenCalledWith(32768)
    expect(setKvmRedirectionSapSpy).toHaveBeenCalledWith(AMT_REDIRECTION_SERVICE_ENABLE_STATE.Enabled)
    expect(putIpsOptInServiceSpy).not.toHaveBeenCalled()
    expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32768)
  })

  it('should set amt features - enable IDER', async () => {
    req.body.enableIDER = true

    await setAMTFeatures(req, resSpy)
    expect(resSpy.status).toHaveBeenCalledWith(200)
    expect(resSpy.json).toHaveBeenCalled()
    expect(mqttSpy).toHaveBeenCalled()
    expect(putRedirectionServiceSpy).toHaveBeenCalled()
    expect(setRedirectionServiceSpy).toHaveBeenCalledWith(32771)
    expect(setKvmRedirectionSapSpy).toHaveBeenCalledWith(AMT_REDIRECTION_SERVICE_ENABLE_STATE.Enabled)
    expect(putIpsOptInServiceSpy).not.toHaveBeenCalled()
    expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32768)
  })

  it('should set amt features - disable IDER', async () => {
    redirectionSpy.mockResolvedValue({
      AMT_RedirectionService: { EnabledState: AMT_REDIRECTION_SERVICE_ENABLE_STATE.Other, ListenerEnabled: 'false' }
    })

    await setAMTFeatures(req, resSpy)
    expect(resSpy.status).toHaveBeenCalledWith(200)
    expect(resSpy.json).toHaveBeenCalled()
    expect(mqttSpy).toHaveBeenCalled()
    expect(putRedirectionServiceSpy).toHaveBeenCalled()
    expect(setRedirectionServiceSpy).toHaveBeenCalledWith(32770)
    expect(setKvmRedirectionSapSpy).toHaveBeenCalledWith(AMT_REDIRECTION_SERVICE_ENABLE_STATE.Enabled)
    expect(putIpsOptInServiceSpy).not.toHaveBeenCalled()
    expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32768)
  })

  it('should set amt features - disable all', async () => {
    redirectionSpy.mockResolvedValue({
      AMT_RedirectionService: { EnabledState: AMT_REDIRECTION_SERVICE_ENABLE_STATE.Disabled, ListenerEnabled: 'false' }
    })

    req.body.enableIDER = false
    req.body.enableSOL = false
    req.body.enableKVM = false

    await setAMTFeatures(req, resSpy)
    expect(resSpy.status).toHaveBeenCalledWith(200)
    expect(resSpy.json).toHaveBeenCalled()
    expect(mqttSpy).toHaveBeenCalled()
    expect(putRedirectionServiceSpy).toHaveBeenCalled()
    expect(setRedirectionServiceSpy).toHaveBeenCalledWith(32768)
    expect(setKvmRedirectionSapSpy).toHaveBeenCalledWith(AMT_REDIRECTION_SERVICE_ENABLE_STATE.Disabled)
    expect(putIpsOptInServiceSpy).not.toHaveBeenCalled()
    expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32768)
  })

  it('should set amt features - enable HTTPS boot support', async () => {
    req.body.ocr = true

    await setAMTFeatures(req, resSpy)
    expect(resSpy.status).toHaveBeenCalledWith(200)
    expect(resSpy.json).toHaveBeenCalled()
    expect(mqttSpy).toHaveBeenCalled()
    expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32769)
  })

  it('should set amt features - disable HTTPS boot support', async () => {
    req.body.ocr = false

    await setAMTFeatures(req, resSpy)
    expect(resSpy.status).toHaveBeenCalledWith(200)
    expect(resSpy.json).toHaveBeenCalled()
    expect(mqttSpy).toHaveBeenCalled()
    expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32768)
  })

  it('should set amt features - and fail', async () => {
    redirectionSpy.mockRejectedValue({})
    await setAMTFeatures(req, resSpy)
    expect(resSpy.status).toHaveBeenCalledWith(500)
    expect(resSpy.json).toHaveBeenCalled()
    expect(mqttSpy).toHaveBeenCalled()
  })

  describe('rpe without ocr — preserves current OCR state', () => {
    let getBootCapsSpy: MockInstance
    let setRPESpy: MockInstance
    let getOCRDataSpy: MockInstance

    beforeEach(() => {
      // Remove ocr from body so the RPE-only branch is exercised and clear any
      // residual state from earlier tests so the request is isolated per case.
      delete req.body.ocr
      delete req.body.rpe
      getBootCapsSpy = vi.spyOn(req.deviceAction, 'getBootCapabilities')
      setRPESpy = vi.spyOn(req.deviceAction, 'setRPE')
      getOCRDataSpy = vi.spyOn(req.deviceAction, 'getOCRData')
      getBootCapsSpy.mockResolvedValue({ Body: { AMT_BootCapabilities: { PlatformErase: 0x4 } } })
      setRPESpy.mockResolvedValue(undefined)
    })

    it('enables RPE and preserves OCR-on → boot state 32771 (both)', async () => {
      req.body.rpe = true
      getOCRDataSpy.mockResolvedValue({ bootService: { CIM_BootService: { EnabledState: 32769 } } })

      await setAMTFeatures(req, resSpy)

      expect(resSpy.status).toHaveBeenCalledWith(200)
      expect(setRPESpy).toHaveBeenCalledWith(true)
      expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32771)
    })

    it('enables RPE and preserves OCR-off → boot state 32770 (RPE only)', async () => {
      req.body.rpe = true
      getOCRDataSpy.mockResolvedValue({ bootService: { CIM_BootService: { EnabledState: 32768 } } })

      await setAMTFeatures(req, resSpy)

      expect(resSpy.status).toHaveBeenCalledWith(200)
      expect(setRPESpy).toHaveBeenCalledWith(true)
      expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32770)
    })

    it('disables RPE and preserves OCR-on → boot state 32769 (OCR only)', async () => {
      req.body.rpe = false
      getOCRDataSpy.mockResolvedValue({ bootService: { CIM_BootService: { EnabledState: 32771 } } })

      await setAMTFeatures(req, resSpy)

      expect(resSpy.status).toHaveBeenCalledWith(200)
      expect(setRPESpy).toHaveBeenCalledWith(false)
      expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32769)
    })

    it('disables RPE and preserves OCR-off → boot state 32768 (both off)', async () => {
      req.body.rpe = false
      getOCRDataSpy.mockResolvedValue({ bootService: { CIM_BootService: { EnabledState: 32768 } } })

      await setAMTFeatures(req, resSpy)

      expect(resSpy.status).toHaveBeenCalledWith(200)
      expect(setRPESpy).toHaveBeenCalledWith(false)
      expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32768)
    })

    it('returns 400 when device does not support RPE', async () => {
      req.body.rpe = true
      req.body.enableSOL = false
      req.body.userConsent = 'kvm'
      getBootCapsSpy.mockResolvedValue({ Body: { AMT_BootCapabilities: { PlatformErase: 0 } } })

      await setAMTFeatures(req, resSpy)

      expect(resSpy.status).toHaveBeenCalledWith(400)
      expect(setRedirectionServiceSpy).not.toHaveBeenCalled()
      expect(setKvmRedirectionSapSpy).not.toHaveBeenCalled()
      expect(putRedirectionServiceSpy).not.toHaveBeenCalled()
      expect(putIpsOptInServiceSpy).not.toHaveBeenCalled()
      expect(setRPESpy).not.toHaveBeenCalled()
      expect(bootServiceStateChangeSpy).not.toHaveBeenCalled()
    })

    it.each([true, false])('updates SOL to %s when unsupported RPE is disabled', async (enableSOL) => {
      req.body.rpe = false
      req.body.enableSOL = enableSOL
      getBootCapsSpy.mockResolvedValue({ Body: { AMT_BootCapabilities: { PlatformErase: 0 } } })
      redirectionSpy.mockResolvedValue({
        AMT_RedirectionService: {
          EnabledState: enableSOL
            ? AMT_REDIRECTION_SERVICE_ENABLE_STATE.Disabled
            : AMT_REDIRECTION_SERVICE_ENABLE_STATE.Enabled,
          ListenerEnabled: true
        }
      })

      await setAMTFeatures(req, resSpy)

      expect(resSpy.status).toHaveBeenCalledWith(200)
      expect(setRedirectionServiceSpy).toHaveBeenCalledWith(enableSOL ? 32770 : 32768)
      expect(putRedirectionServiceSpy).toHaveBeenCalled()
      expect(setRPESpy).not.toHaveBeenCalled()
      expect(bootServiceStateChangeSpy).not.toHaveBeenCalled()
    })

    it('updates OCR when unsupported RPE is disabled', async () => {
      req.body.rpe = false
      req.body.ocr = true
      getBootCapsSpy.mockResolvedValue({ Body: { AMT_BootCapabilities: { PlatformErase: 0 } } })

      await setAMTFeatures(req, resSpy)

      expect(resSpy.status).toHaveBeenCalledWith(200)
      expect(setRPESpy).not.toHaveBeenCalled()
      expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32769)
    })
  })

  describe('ocr without rpe — preserves current RPE state', () => {
    beforeEach(() => {
      delete req.body.rpe
    })

    it('enables OCR and preserves RPE-on → boot state 32771 (both)', async () => {
      req.body.ocr = true
      getBootOptionsSpy.mockResolvedValue({ AMT_BootSettingData: { RPE: true } })
      getOCRDataSpy.mockResolvedValue({ bootService: { CIM_BootService: { EnabledState: 32770 } } })

      await setAMTFeatures(req, resSpy)

      expect(resSpy.status).toHaveBeenCalledWith(200)
      expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32771)
    })

    it('enables OCR and preserves RPE-off → boot state 32769 (OCR only)', async () => {
      req.body.ocr = true
      getBootOptionsSpy.mockResolvedValue({ AMT_BootSettingData: { RPE: false } })
      getOCRDataSpy.mockResolvedValue({ bootService: { CIM_BootService: { EnabledState: 32768 } } })

      await setAMTFeatures(req, resSpy)

      expect(resSpy.status).toHaveBeenCalledWith(200)
      expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32769)
    })

    it('disables OCR and preserves RPE-on → boot state 32770 (RPE only)', async () => {
      req.body.ocr = false
      getBootOptionsSpy.mockResolvedValue({ AMT_BootSettingData: { RPE: true } })
      getOCRDataSpy.mockResolvedValue({ bootService: { CIM_BootService: { EnabledState: 32771 } } })

      await setAMTFeatures(req, resSpy)

      expect(resSpy.status).toHaveBeenCalledWith(200)
      expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32770)
    })

    it('disables OCR and preserves RPE-off → boot state 32768 (both off)', async () => {
      req.body.ocr = false
      getBootOptionsSpy.mockResolvedValue({ AMT_BootSettingData: { RPE: false } })
      getOCRDataSpy.mockResolvedValue({ bootService: { CIM_BootService: { EnabledState: 32769 } } })

      await setAMTFeatures(req, resSpy)

      expect(resSpy.status).toHaveBeenCalledWith(200)
      expect(bootServiceStateChangeSpy).toHaveBeenCalledWith(32768)
    })
  })
})
