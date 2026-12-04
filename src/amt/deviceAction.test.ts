/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { vi, type MockInstance } from 'vitest'
import { type AMT, type CIM } from '@device-management-toolkit/wsman-messages'
import { type Selector } from '@device-management-toolkit/wsman-messages/WSMan.js'
import { type Models } from '@device-management-toolkit/wsman-messages/ips/models.js'
import { type CIRASocket } from '../models/models.js'
import { RPE_TLV_PSID, RPE_TLV_SSD_PASSWORD } from '../routes/amt/rpeConstants.js'
import {
  addAlarmClockOccurrenceResponse,
  alarmClockOccurrences,
  amtMessageLog,
  auditLog,
  biosElement,
  bootCapabilities,
  cancelOptInResponse,
  card,
  chassis,
  chip,
  computerSystemPackage,
  deleteAlarmClockOccurrence,
  enumerateResponse,
  enumerateResponseIPSAlarmClockOccurrence,
  generalSettings,
  kvmRedirectionSettingDataResponse,
  mediaAccessDevice,
  osPowerSavingStateChangeGetResponse,
  physicalMemory,
  physicalPackage,
  positionToFirstRecord,
  processor,
  putKVMRedirectionSettingDataResponse,
  screenSettingDataResponse,
  sendOptInCodeResponse,
  serviceAvailableToElement,
  setupAndConfigurationServiceResponse,
  softwareIdentityResponse,
  startOptInResponse,
  systemPackaging
} from '../test/helper/wsmanResponses.js'
import { CIRAHandler } from './CIRAHandler.js'
import { buildRpeTlvs, DeviceAction } from './DeviceAction.js'
import { HttpHandler } from './HttpHandler.js'
import { logger } from '../logging/index.js'

describe('buildRpeTlvs', () => {
  it('encodes an erase mask without credentials', () => {
    const result = buildRpeTlvs(0x04000040, [])

    expect(result.count).toBe(1)
    expect(Buffer.from(result.encoded, 'base64')).toEqual(Buffer.from('868001000400000040000004', 'hex'))
  })

  it('encodes and clears credential buffers', () => {
    const psid = Buffer.from('ID', 'utf8')
    const password = Buffer.from('pw', 'utf8')
    const result = buildRpeTlvs(0x4, [
      { type: RPE_TLV_PSID, value: psid },
      { type: RPE_TLV_SSD_PASSWORD, value: password }
    ])

    expect(result.count).toBe(3)
    expect(Buffer.from(result.encoded, 'base64')).toEqual(
      Buffer.from('86800100040000000400000086800a0002000000494486801400020000007077', 'hex')
    )
    expect(psid).toEqual(Buffer.alloc(2))
    expect(password).toEqual(Buffer.alloc(2))
  })
})

describe('Device Action Tests', () => {
  let enumerateSpy: MockInstance
  let pullSpy: MockInstance
  let getSpy: MockInstance
  let sendSpy: MockInstance
  let deleteSpy: MockInstance
  let device: DeviceAction
  beforeEach(() => {
    const socket: CIRASocket = null
    const handler = new CIRAHandler(new HttpHandler(), 'admin', 'P@ssw0rd')
    device = new DeviceAction(handler, socket)
    enumerateSpy = vi.spyOn(device.ciraHandler, 'Enumerate')
    pullSpy = vi.spyOn(device.ciraHandler, 'Pull')
    getSpy = vi.spyOn(device.ciraHandler, 'Get')
    sendSpy = vi.spyOn(device.ciraHandler, 'Send')
    deleteSpy = vi.spyOn(device.ciraHandler, 'Delete')
  })

  afterEach(() => {
    getSpy.mockReset()
    enumerateSpy.mockReset()
    pullSpy.mockReset()
    deleteSpy.mockReset()
  })

  describe('power', () => {
    it('should return null when enumerate call to power state is null', async () => {
      enumerateSpy.mockResolvedValueOnce(null)
      const result = await device.getPowerState()
      expect(result).toBe(null)
    })
    it('should return power state', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValue({ Envelope: { Body: {} } })
      const result = await device.getPowerState()
      expect(result).toEqual({})
    })
    it('should return power state', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValue(serviceAvailableToElement)
      const result = await device.getPowerState()
      expect(result.PullResponse.Items.CIM_AssociatedPowerManagementService.PowerState).toBe(4)
    })
    it('should send power action', async () => {
      getSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } } } })
      const result = await device.sendPowerAction(10)
      expect(result).toEqual({ Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } } })
    })
  })

  describe('ips_power', () => {
    it('should return current OS PowerSaving State', async () => {
      getSpy.mockResolvedValueOnce(osPowerSavingStateChangeGetResponse)
      const result = await device.getOSPowerSavingState()
      expect(result).toBe(osPowerSavingStateChangeGetResponse.Envelope)
    })
    it('should request OS Power Saving State Change action', async () => {
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { RequestOSPowerSavingStateChange_OUTPUT: { ReturnValue: 0 } } }
      })
      const result = await device.requestOSPowerSavingStateChange(2)
      expect(result).toEqual({ Body: { RequestOSPowerSavingStateChange_OUTPUT: { ReturnValue: 0 } } })
    })
  })

  describe('boot', () => {
    it('should forceBootMode', async () => {
      sendSpy.mockResolvedValue(null)
      const result = await device.forceBootMode()
      expect(sendSpy).toHaveBeenCalled()
      expect(result).toBe(null)
    })
    it('should changeBootOrder', async () => {
      sendSpy.mockResolvedValue({})
      const bootSourceSetting: CIM.Types.BootConfigSetting.InstanceID = 'Intel(r) AMT: Force PXE Boot'
      const result = await device.changeBootOrder(bootSourceSetting)
      expect(sendSpy).toHaveBeenCalled()
      expect(result).toEqual({})
    })
    it('should revert changeBootOrder', async () => {
      sendSpy.mockResolvedValue({})
      const result = await device.changeBootOrder()
      expect(sendSpy).toHaveBeenCalled()
      expect(result).toEqual({})
    })
    it('should getBootSettingSource', async () => {
      sendSpy.mockResolvedValue({})
      const result = await device.getBootSettingSource()
      expect(sendSpy).toHaveBeenCalled()
      expect(result).toEqual({})
    })
    it('should setBootConfiguration', async () => {
      sendSpy.mockResolvedValue({ Envelope: { Body: {} } })
      const bootSettingData: AMT.Models.BootSettingData = {
        ElementName: 'test',
        BIOSPause: false,
        BIOSSetup: false,
        BootMediaIndex: 0,
        ConfigurationDataReset: false,
        FirmwareVerbosity: 0,
        ForcedProgressEvents: false,
        IDERBootDevice: 0,
        LockKeyboard: false,
        LockPowerButton: false,
        LockResetButton: false,
        LockSleepButton: false,
        ReflashBIOS: false,
        SecureErase: false,
        UseIDER: false,
        UserPasswordBypass: false,
        UseSafeMode: false,
        UseSOL: false
      }
      const result = await device.setBootConfiguration(bootSettingData)
      expect(sendSpy).toHaveBeenCalled()
      expect(result).toEqual({})
    })
    it('should getBootOptions', async () => {
      getSpy.mockResolvedValue({ Envelope: { Body: {} } })
      const result = await device.getBootOptions()
      expect(getSpy).toHaveBeenCalled()
      expect(result).toEqual({})
    })
  })

  describe('version', () => {
    it('should return null when enumerate call to software identity is null', async () => {
      enumerateSpy.mockResolvedValueOnce(null)
      const result = await device.getSoftwareIdentity()
      expect(result).toBe(null)
    })
    it('should return null when pull call to software identity is null', async () => {
      enumerateSpy.mockResolvedValueOnce({
        Envelope: {
          Header: {
            To: 'http://schemas.xmlsoap.org/ws/2004/08/addressing/role/anonymous',
            RelatesTo: '0',
            Action: 'http://schemas.xmlsoap.org/ws/2004/09/enumeration/EnumerateResponse',
            MessageID: 'uuid:00000000-8086-8086-8086-000000000001',
            ResourceURI: 'http://schemas.dmtf.org/wbem/wscim/1/cim-schema/2/CIM_SoftwareIdentity'
          },
          Body: { EnumerateResponse: { EnumerationContext: '01000000-0000-0000-0000-000000000000' } }
        }
      })
      pullSpy.mockResolvedValue(softwareIdentityResponse)
      const result = await device.getSoftwareIdentity()
      expect(result).toBe(softwareIdentityResponse.Envelope.Body)
    })
    it('should get AMT SetupAndConfigurationService ', async () => {
      getSpy.mockResolvedValueOnce(setupAndConfigurationServiceResponse)
      const result = await device.getSetupAndConfigurationService()
      expect(result).toBe(setupAndConfigurationServiceResponse.Envelope)
    })
  })

  describe('general settings', () => {
    it('should get general settings ', async () => {
      getSpy.mockResolvedValueOnce(generalSettings)
      const result = await device.getGeneralSettings()
      expect(result).toBe(generalSettings.Envelope)
    })
  })

  describe('user consent code', () => {
    it('should request for user consent code ', async () => {
      getSpy.mockResolvedValueOnce(startOptInResponse)
      const result = await device.requestUserConsentCode()
      expect(result).toBe(startOptInResponse.Envelope)
    })
    it('should cancel for user consent code ', async () => {
      getSpy.mockResolvedValueOnce(cancelOptInResponse)
      const result = await device.cancelUserConsentCode()
      expect(result).toBe(cancelOptInResponse.Envelope)
    })
    it('should send for user consent code ', async () => {
      getSpy.mockResolvedValueOnce(sendOptInCodeResponse)
      const result = await device.sendUserConsentCode(985167)
      expect(result).toBe(sendOptInCodeResponse.Envelope)
    })
  })

  describe('event log', () => {
    it('should get event log ', async () => {
      getSpy.mockResolvedValueOnce(positionToFirstRecord)
      getSpy.mockResolvedValueOnce(amtMessageLog)
      const result = await device.getEventLog()
      expect(result).toBe(amtMessageLog.Envelope)
    })
    it('should return null if fails to get event log', async () => {
      getSpy.mockResolvedValueOnce(null)
      const result = await device.getEventLog()
      expect(result).toBe(null)
    })
  })

  describe('auditLog', () => {
    it('should get audit log', async () => {
      getSpy.mockResolvedValueOnce(auditLog)
      const result = await device.getAuditLog(1)
      expect(result).toBe(auditLog.Envelope.Body)
    })
    it('should return null if fails to get audit log', async () => {
      getSpy.mockResolvedValueOnce(null)
      await expect(device.getAuditLog(1)).rejects.toThrow('unable to retrieve audit log')
    })
  })

  describe('amt features', () => {
    it('should get IPS Opt In Service', async () => {
      getSpy.mockResolvedValue({ Envelope: { Body: {} } })
      const result = await device.getIpsOptInService()
      expect(result).toEqual({})
    })
    it('should put IPS Opt In Service', async () => {
      getSpy.mockResolvedValue({ Envelope: { Body: {} } })
      const result = await device.putIpsOptInService({} as any)
      expect(result).toEqual({})
    })
    it('should get kvm', async () => {
      getSpy.mockResolvedValueOnce({ Envelope: { Body: {} } })
      const result = await device.getKvmRedirectionSap()
      expect(result).toEqual({})
    })
    it('should set kvm', async () => {
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } })
      const result = await device.setKvmRedirectionSap(6)
      expect(result).toEqual({ RequestStateChange_OUTPUT: { ReturnValue: 0 } })
    })
    it('should get redirection service', async () => {
      getSpy.mockResolvedValueOnce({ Envelope: { Body: {} } })
      const result = await device.getRedirectionService()
      expect(result).toEqual({})
    })
    it('should put redirection service', async () => {
      sendSpy.mockResolvedValue({ Envelope: { Body: {} } })
      const result = await device.putRedirectionService({} as any)
      expect(result).toEqual({})
    })
    it('should set redirection service state', async () => {
      sendSpy.mockResolvedValue({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } })
      const result = await device.setRedirectionService(32768)
      expect(result).toEqual({ RequestStateChange_OUTPUT: { ReturnValue: 0 } })
    })
    it('should get KVM redirection SAP', async () => {
      getSpy.mockResolvedValueOnce({ Envelope: { Body: {} } })
      const result = await device.getKvmRedirectionSap()
      expect(result).toEqual({})
    })
  })

  describe('hardware information', () => {
    it('should get ComputerSystemPackage', async () => {
      getSpy.mockResolvedValue(computerSystemPackage)
      const result = await device.getComputerSystemPackage()
      expect(result).toEqual(computerSystemPackage.Envelope)
    })
    it('should get Chassis', async () => {
      getSpy.mockResolvedValue(chassis)
      const result = await device.getChassis()
      expect(result).toEqual(chassis.Envelope)
    })
    it('should get Card', async () => {
      getSpy.mockResolvedValue(card)
      const result = await device.getCard()
      expect(result).toEqual(card.Envelope)
    })
    it('should get BIOSElement', async () => {
      getSpy.mockResolvedValue(biosElement)
      const result = await device.getBIOSElement()
      expect(result).toEqual(biosElement.Envelope)
    })
    it('should return null when enumerate call to getProcessor fails', async () => {
      enumerateSpy.mockResolvedValueOnce(null)
      const result = await device.getProcessor()
      expect(result).toBe(null)
    })
    it('should get processor', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValue(processor)
      const result = await device.getProcessor()
      expect(result).toEqual(processor.Envelope)
    })
    it('should return null when enumerate call to getPhysicalMemory fails', async () => {
      enumerateSpy.mockResolvedValueOnce(null)
      const result = await device.getPhysicalMemory()
      expect(result).toBe(null)
    })
    it('should get PhysicalMemory', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValue(physicalMemory)
      const result = await device.getPhysicalMemory()
      expect(result).toEqual(physicalMemory.Envelope)
    })
    it('should return null when enumerate call to getMediaAccessDevice fails', async () => {
      enumerateSpy.mockResolvedValueOnce(null)
      const result = await device.getMediaAccessDevice()
      expect(result).toBe(null)
    })
    it('should get MediaAccessDevice', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValue(mediaAccessDevice)
      const result = await device.getMediaAccessDevice()
      expect(result).toEqual(mediaAccessDevice.Envelope)
    })
    it('should return null when enumerate call to getPhysicalPackage fails', async () => {
      enumerateSpy.mockResolvedValueOnce(null)
      const result = await device.getPhysicalPackage()
      expect(result).toBe(null)
    })
    it('should get PhysicalPackage', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValue(physicalPackage)
      const result = await device.getPhysicalPackage()
      expect(result).toEqual(physicalPackage.Envelope)
    })
    it('should return null when enumerate call to getSystemPackaging fails', async () => {
      enumerateSpy.mockResolvedValueOnce(null)
      const result = await device.getSystemPackaging()
      expect(result).toBe(null)
    })
    it('should get SystemPackaging', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValue(systemPackaging)
      const result = await device.getSystemPackaging()
      expect(result).toEqual(systemPackaging.Envelope)
    })
    it('should return null when enumerate call to getChip fails', async () => {
      enumerateSpy.mockResolvedValueOnce(null)
      const result = await device.getChip()
      expect(result).toBe(null)
    })
    it('should get Chip', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValue(chip)
      const result = await device.getChip()
      expect(result).toEqual(chip.Envelope)
    })
  })

  describe('boot capabilities and RPE', () => {
    it('should get boot capabilities', async () => {
      getSpy.mockResolvedValueOnce(bootCapabilities)
      const result = await device.getBootCapabilities()
      expect(result).toEqual(bootCapabilities.Envelope)
    })
    it('should set RPE enabled', async () => {
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPESupported: true, RPE: false } } }
      })
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: {} } })
      await device.setRPE(true)
      expect(getSpy).toHaveBeenCalled()
      expect(sendSpy).toHaveBeenCalled()
    })
    it('should send remote erase with non-zero mask', async () => {
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPESupported: true, RPE: true } } }
      })
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce(serviceAvailableToElement)
      getSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } } } })
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32768)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32770)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: {} } }) // Put(putBody)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { SetBootConfigRole_OUTPUT: { ReturnValue: 0 } } } }) // forceBootMode(1)
      await device.sendRPE(3)
      expect(getSpy).toHaveBeenCalled()
      expect(sendSpy).toHaveBeenCalled()
    })
    it('should send remote erase with zero mask sets PlatformErase to false', async () => {
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', PlatformErase: true, RPE: true } } }
      })
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce(serviceAvailableToElement)
      getSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } } } })
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32768)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32770)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: {} } }) // Put(putBody)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { SetBootConfigRole_OUTPUT: { ReturnValue: 0 } } } }) // forceBootMode(1)
      await device.sendRPE(0)
      expect(getSpy).toHaveBeenCalled()
      expect(sendSpy).toHaveBeenCalled()
    })
    it('should enable RPE before sending remote erase when it is disabled', async () => {
      // Call order:
      // Send#1: RequestStateChange(32768)
      // Get#1:  getBootOptions → RPE: false  → triggers setRPE path
      //   Get#2:  getBootOptions inside setRPE
      //   Send#2: setBootConfiguration inside setRPE
      // Get#3:  getBootOptions re-fetch after setRPE
      // Send#3: RequestStateChange(32770)
      // Send#4: BootSettingData.Put
      // Send#5: forceBootMode(1)
      // Enumerate + Pull: getPowerState
      // Get#4:  sendPowerAction
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32768)
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPESupported: true, RPE: false } } }
      }) // initial getBootOptions → RPE disabled
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPESupported: true, RPE: false } } }
      }) // getBootOptions inside setRPE
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: {} } }) // setBootConfiguration inside setRPE
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPESupported: true, RPE: true } } }
      }) // getBootOptions re-fetch after setRPE
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32770)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: {} } }) // BootSettingData.Put
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { SetBootConfigRole_OUTPUT: { ReturnValue: 0 } } } }) // forceBootMode(1)
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce(serviceAvailableToElement)
      getSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } } } })

      await device.sendRPE(3)

      expect(sendSpy).toHaveBeenCalledTimes(5)
    })
    it('should clear boot order only for CSME-only remote erase requests', async () => {
      const changeBootOrderSpy = vi.spyOn(device, 'changeBootOrder').mockResolvedValue({})
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPESupported: true, RPE: true } } }
      })
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce(serviceAvailableToElement)
      getSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } } } })
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32768)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32770)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: {} } }) // Put(putBody)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { SetBootConfigRole_OUTPUT: { ReturnValue: 0 } } } }) // forceBootMode(1)

      await device.sendRPE(0x10000)

      expect(changeBootOrderSpy).toHaveBeenCalledTimes(1)
    })
    it('should preserve boot order for combined CSME and hardware remote erase requests', async () => {
      const changeBootOrderSpy = vi.spyOn(device, 'changeBootOrder').mockResolvedValue({})
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPESupported: true, RPE: true } } }
      })
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce(serviceAvailableToElement)
      getSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } } } })
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32768)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32770)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: {} } }) // Put(putBody)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { SetBootConfigRole_OUTPUT: { ReturnValue: 0 } } } }) // forceBootMode(1)

      await device.sendRPE(0x10004)

      expect(changeBootOrderSpy).not.toHaveBeenCalled()
    })
    it('should serialize hardware erase mask with UEFI boot parameter elements', async () => {
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPESupported: true, RPE: true } } }
      })
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce(serviceAvailableToElement)
      getSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } } } })
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32768)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32770)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: {} } }) // Put(putBody)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { SetBootConfigRole_OUTPUT: { ReturnValue: 0 } } } }) // forceBootMode(1)

      await device.sendRPE(0x4)

      const putXml = sendSpy.mock.calls[2][1] as string
      expect(putXml).toContain('UefiBootParametersArray')
      expect(putXml).toContain('UefiBootNumberOfParams')
      expect(putXml).not.toContain('UEFIBootParametersArray')
      expect(putXml).not.toContain('UEFIBootNumberOfParams')
      expect(putXml).toContain('<h:UefiBootParametersArray>hoABAAQAAAAEAAAA</h:UefiBootParametersArray>')
      const paramMatches = putXml.match(/<h:UefiBootParametersArray>/g) ?? []
      expect(paramMatches.length).toBe(1)
      expect(putXml).toContain('<h:UefiBootNumberOfParams>1</h:UefiBootNumberOfParams>')
    })
    it('should encode combined hardware erase bits as a single Uefi parameter mask', async () => {
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPESupported: true, RPE: true } } }
      })
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce(serviceAvailableToElement)
      getSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } } } })
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32768)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32770)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: {} } }) // Put(putBody)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { SetBootConfigRole_OUTPUT: { ReturnValue: 0 } } } }) // forceBootMode(1)

      await device.sendRPE(0x04000040)

      const putXml = sendSpy.mock.calls[2][1] as string
      expect(putXml).toContain('<h:UefiBootParametersArray>hoABAAQAAABAAAAE</h:UefiBootParametersArray>')
      expect(putXml).toContain('<h:UefiBootNumberOfParams>1</h:UefiBootNumberOfParams>')
      expect(putXml).toContain('<h:SecureErase>false</h:SecureErase>')
      expect(putXml).toContain('<h:ReflashBIOS>false</h:ReflashBIOS>')
    })
    it.each([
      { password: 'mypassword', psid: undefined },
      { password: undefined, psid: 'drive-psid' },
      { password: 'master-password', psid: 'drive-psid' },
      { password: '', psid: '' },
      { password: 'p'.repeat(33), psid: undefined },
      { password: 'p'.repeat(64), psid: 's'.repeat(64) },
      { password: '\u00e9'.repeat(32), psid: undefined },
      { password: '\u00e9'.repeat(16) + 'p'.repeat(32), psid: undefined }
    ])('should encode RPE credentials in UEFI TLVs: $password / $psid', async ({ password, psid }) => {
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPESupported: true, RPE: true } } }
      })
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce(serviceAvailableToElement)
      getSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } } } })
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32768)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32770)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: {} } }) // Put(putBody)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { SetBootConfigRole_OUTPUT: { ReturnValue: 0 } } } }) // forceBootMode(1)

      await device.sendRPE(0x4, { ssdPassword: password, psid })

      const putXml = sendSpy.mock.calls[2][1] as string
      expect(putXml).not.toContain('RSEPassword')
      const encoded = putXml.match(/<h:UefiBootParametersArray>([^<]+)<\/h:UefiBootParametersArray>/)?.[1]
      expect(encoded).toBeDefined()
      const raw = Buffer.from(encoded!, 'base64')
      expect(raw.subarray(0, 12)).toEqual(Buffer.from('868001000400000004000000', 'hex'))
      let offset = 12
      let count = 1
      for (const { type, value } of [
        { type: RPE_TLV_PSID, value: psid },
        { type: RPE_TLV_SSD_PASSWORD, value: password }
      ]) {
        if (!value) continue
        expect(raw.readUInt16LE(offset)).toBe(0x8086)
        expect(raw.readUInt16LE(offset + 2)).toBe(type)
        const length = raw.readUInt32LE(offset + 4)
        expect(length).toBe(Buffer.byteLength(value, 'utf8'))
        expect(raw.subarray(offset + 8, offset + 8 + length)).toEqual(Buffer.from(value, 'utf8'))
        offset += 8 + length
        count++
      }
      expect(offset).toBe(raw.length)
      expect(putXml).toContain(`<h:UefiBootNumberOfParams>${count}</h:UefiBootNumberOfParams>`)
    })
    it.each([
      ['p'.repeat(65), undefined],
      ['\u00e9'.repeat(33), undefined],
      [undefined, 's'.repeat(65)]
    ])('should reject oversized credentials before changing device state', async (password, psid) => {
      await expect(device.sendRPE(4, { ssdPassword: password, psid })).rejects.toThrow('must not exceed 64 bytes')
      expect(sendSpy).not.toHaveBeenCalled()
      expect(getSpy).not.toHaveBeenCalled()
    })
    it('should omit hardware TLVs and credentials for CSME-only requests', async () => {
      vi.spyOn(device, 'changeBootOrder').mockResolvedValue({})
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPE: true } } }
      })
      vi.spyOn(device, 'getPowerState').mockResolvedValue(serviceAvailableToElement.Envelope.Body)
      vi.spyOn(device, 'sendPowerAction').mockResolvedValue({
        Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } }
      })
      sendSpy
        .mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } })
        .mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } })
        .mockResolvedValueOnce({ Envelope: { Body: {} } })
        .mockResolvedValueOnce({ Envelope: { Body: { SetBootConfigRole_OUTPUT: { ReturnValue: 0 } } } })

      await device.sendRPE(0x10000, { ssdPassword: 'p'.repeat(65), psid: 's'.repeat(65) })

      const putXml = sendSpy.mock.calls[2][1] as string
      expect(putXml).toContain('<h:ConfigurationDataReset>true</h:ConfigurationDataReset>')
      expect(putXml).not.toContain('UefiBootParametersArray')
      expect(putXml).not.toContain('RSEPassword')
    })
    it('should redact credential-bearing UEFI parameters from diagnostic XML', async () => {
      vi.stubEnv('MPS_RPE_LOG_REDACTED_XML', '1')
      const logSpy = vi.spyOn(logger, 'info')
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPE: true } } }
      })
      vi.spyOn(device, 'getPowerState').mockResolvedValue(serviceAvailableToElement.Envelope.Body)
      vi.spyOn(device, 'sendPowerAction').mockResolvedValue({
        Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } }
      })
      sendSpy
        .mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } })
        .mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } })
        .mockResolvedValueOnce({ Envelope: { Body: {} } })
        .mockResolvedValueOnce({ Envelope: { Body: { SetBootConfigRole_OUTPUT: { ReturnValue: 0 } } } })

      try {
        await device.sendRPE(4, { ssdPassword: 'password', psid: 'psid' })
        const putXml = sendSpy.mock.calls[2][1] as string
        const encoded = putXml.match(/<h:UefiBootParametersArray>([^<]+)<\/h:UefiBootParametersArray>/)?.[1]
        const diagnostic = logSpy.mock.calls.find(([message]) => String(message).includes('PUT XML'))?.[0]
        expect(diagnostic).toContain('<h:UefiBootParametersArray>***</h:UefiBootParametersArray>')
        expect(diagnostic).not.toContain(encoded)
        expect(diagnostic).not.toContain('password')
      } finally {
        vi.unstubAllEnvs()
      }
    })
    it('should query live power state and send Power On (2) when system is off (state 8)', async () => {
      const sendPowerActionSpy = vi
        .spyOn(device, 'sendPowerAction')
        .mockResolvedValue({ Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } } } as any)
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPESupported: true, RPE: true } } }
      })
      // getPowerState fallback: enumerate + pull returning PowerState '8' (off)
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce({
        Envelope: {
          Body: {
            PullResponse: {
              Items: { CIM_AssociatedPowerManagementService: { PowerState: 8 } }
            }
          }
        }
      })
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32768)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32770)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: {} } }) // Put(putBody)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { SetBootConfigRole_OUTPUT: { ReturnValue: 0 } } } }) // forceBootMode(1)

      await device.sendRPE(0x4)

      expect(sendPowerActionSpy).toHaveBeenCalledWith(2)
    })
    it('should query live power state and send Power On (2) when system is off-hard (state 6)', async () => {
      const sendPowerActionSpy = vi
        .spyOn(device, 'sendPowerAction')
        .mockResolvedValue({ Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } } } as any)
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPESupported: true, RPE: true } } }
      })
      // getPowerState fallback: enumerate + pull returning PowerState '6' (off-hard)
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce({
        Envelope: {
          Body: {
            PullResponse: {
              Items: { CIM_AssociatedPowerManagementService: { PowerState: 6 } }
            }
          }
        }
      })
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32768)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32770)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: {} } }) // Put(putBody)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { SetBootConfigRole_OUTPUT: { ReturnValue: 0 } } } }) // forceBootMode(1)

      await device.sendRPE(0x4)

      expect(sendPowerActionSpy).toHaveBeenCalledWith(2)
    })
    it('should query live power state and send Master Bus Reset (10) when system is on (state 2)', async () => {
      const sendPowerActionSpy = vi
        .spyOn(device, 'sendPowerAction')
        .mockResolvedValue({ Body: { RequestPowerStateChange_OUTPUT: { ReturnValue: 0 } } } as any)
      getSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_BootSettingData: { ElementName: 'test', RPESupported: true, RPE: true } } }
      })
      // getPowerState fallback: enumerate + pull returning PowerState '2' (on)
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce({
        Envelope: {
          Body: {
            PullResponse: {
              Items: { CIM_AssociatedPowerManagementService: { PowerState: 2 } }
            }
          }
        }
      })
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32768)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { RequestStateChange_OUTPUT: { ReturnValue: 0 } } } }) // RequestStateChange(32770)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: {} } }) // Put(putBody)
      sendSpy.mockResolvedValueOnce({ Envelope: { Body: { SetBootConfigRole_OUTPUT: { ReturnValue: 0 } } } }) // forceBootMode(1)

      await device.sendRPE(0x4)

      expect(sendPowerActionSpy).toHaveBeenCalledWith(10)
    })
  })
  describe('alarm occurrences', () => {
    it('should return null when enumerate call to getAlarmClockOccurrences fails', async () => {
      enumerateSpy.mockResolvedValueOnce(null)
      const result = await device.getAlarmClockOccurrences()
      expect(result).toBe(null)
    })
    it('should get alarm occurrences', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponseIPSAlarmClockOccurrence)
      pullSpy.mockResolvedValueOnce(alarmClockOccurrences)
      const result = await device.getAlarmClockOccurrences()
      expect(result).toEqual(alarmClockOccurrences.Envelope)
    })

    const fakeSelector: Selector = {
      name: 'Name',
      value: 'Alarm Instance Name'
    }
    it('should delete an alarm occurence', async () => {
      deleteSpy.mockResolvedValueOnce(deleteAlarmClockOccurrence)

      const result = await device.deleteAlarmClockOccurrence(fakeSelector)
      expect(result).toEqual(deleteAlarmClockOccurrence.Envelope)
    })

    it('should return null when call to deleteAlarmClockOccurrence fails', async () => {
      deleteSpy.mockResolvedValueOnce(null)
      const result = await device.deleteAlarmClockOccurrence(fakeSelector)
      expect(result).toBe(null)
    })

    const fakeAlarm: Models.AlarmClockOccurrence = {
      DeleteOnCompletion: true,
      ElementName: 'Instance Name',
      InstanceID: 'Instance',
      StartTime: new Date('2022-12-31T23:59:00Z')
    }
    it('should create an alarm occurrence', async () => {
      getSpy.mockResolvedValueOnce(addAlarmClockOccurrenceResponse)

      const result = await device.addAlarmClockOccurrence(fakeAlarm)
      expect(result).toEqual(addAlarmClockOccurrenceResponse.Envelope)
    })
    it('should return null when call to addAlarmClockOccurrence fails', async () => {
      getSpy.mockResolvedValueOnce(null)
      const result = await device.addAlarmClockOccurrence(fakeAlarm)
      expect(result).toBe(null)
    })
  })
  describe('unprovision', () => {
    it('should return 0 when unprovision is run', async () => {
      sendSpy.mockResolvedValue({ Envelope: { Body: { ReturnValue: 0 } } })
      const result = await device.unprovisionDevice()
      expect(result).toEqual({ Body: { ReturnValue: 0 } })
    })
  })

  describe('addCertificate', () => {
    // getCIMCredentialContext
    it('should return null if getCIMCredentialContext returns null', async () => {
      enumerateSpy.mockResolvedValueOnce(null)
      const result = await device.getCIMCredentialContext()
      expect(result).toBeNull()
    })
    it('should return CIMCredentialContextResponse', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce({ Envelope: { Body: { PullResponse: { Items: [] } } } })
      const result = await device.getCIMCredentialContext()
      expect(result).toEqual([])
    })
    // getPublicPrivateKeyPair
    it('should return null if getPublicPrivateKeyPair returns null', async () => {
      enumerateSpy.mockResolvedValueOnce(null)
      const result = await device.getPublicPrivateKeyPair()
      expect(result).toBeNull()
    })
    it('should return PublicPrivateKeyPairResponse', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce({ Envelope: { Body: { PullResponse: { Items: [] } } } })
      const result = await device.getPublicPrivateKeyPair()
      expect(result).toEqual([])
    })
    // getConcreteDependency
    it('should return null if getConcreteDependency returns null', async () => {
      enumerateSpy.mockResolvedValueOnce(null)
      const result = await device.getConcreteDependency()
      expect(result).toBeNull()
    })
    it('should return ConcreteDependencyResponse', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce({ Envelope: { Body: { PullResponse: { Items: [] } } } })
      const result = await device.getConcreteDependency()
      expect(result).toEqual([])
    })
    // getpublicKeyCertificates
    it('should return null if getpublicKeyCertificates returns null', async () => {
      enumerateSpy.mockResolvedValueOnce(null)
      const result = await device.getpublicKeyCertificates()
      expect(result).toBeNull()
    })
    it('should return PublicKeyCertificateResponse', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce({ Envelope: { Body: { PullResponse: { Items: [] } } } })
      const result = await device.getpublicKeyCertificates()
      expect(result).toEqual([])
    })
  })

  describe('addCertificate', () => {
    it('should call AddTrustedRootCertificate for trusted certs', async () => {
      sendSpy.mockResolvedValue({
        Envelope: {
          Body: {
            AddTrustedRootCertificate_OUTPUT: {
              CreatedCertificate: {
                ReferenceParameters: {
                  SelectorSet: { Selector: 'trusted-cert-handle' }
                }
              }
            }
          }
        }
      })

      const result = await device.addCertificate('dummy-cert', true)
      expect(result).toBe('trusted-cert-handle')
    })

    it('should call AddCertificate for untrusted certs', async () => {
      sendSpy.mockResolvedValue({
        Envelope: {
          Body: {
            AddCertificate_OUTPUT: {
              CreatedCertificate: {
                ReferenceParameters: {
                  SelectorSet: { Selector: 'untrusted-cert-handle' }
                }
              }
            }
          }
        }
      })

      const result = await device.addCertificate('dummy-cert', false)
      expect(result).toBe('untrusted-cert-handle')
    })

    it('should return null and log error if response is null', async () => {
      sendSpy.mockResolvedValue(null)
      const result = await device.addCertificate('dummy-cert', false)
      expect(result).toBeNull()
    })
  })

  describe('BootServiceStateChange', () => {
    it('should call BootServiceStateChange with requested state', async () => {
      sendSpy.mockResolvedValue({
        Envelope: {
          Body: {
            RequestStateChange_OUTPUT: { ReturnValue: 0 }
          }
        }
      })
      const result = await device.BootServiceStateChange(1)
      expect(result).toBeUndefined()
    })

    it('should log error if RequestStateChange fails', async () => {
      sendSpy.mockResolvedValue({
        Envelope: {
          Body: {
            RequestStateChange_OUTPUT: { ReturnValue: 1 }
          }
        }
      })
      const result = await device.BootServiceStateChange(1)
      expect(result).toBeUndefined()
    })
  })
  describe('screen and KVM redirection setting data', () => {
    it('should get screen setting data', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValue(screenSettingDataResponse)
      const result = await device.getScreenSettingData()
      expect(pullSpy).toHaveBeenCalled()
      expect(result).toEqual(screenSettingDataResponse.Envelope.Body?.PullResponse)
    })

    it('should return null if getScreenSettingData fails', async () => {
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValue(null)
      const result = await device.getScreenSettingData()
      expect(result).toBeNull()
    })

    it('should get KVM redirection setting data', async () => {
      getSpy.mockResolvedValueOnce(kvmRedirectionSettingDataResponse)
      const result = await device.getKVMRedirectionSettingData()
      expect(getSpy).toHaveBeenCalled()
      expect(result).toEqual(kvmRedirectionSettingDataResponse.Envelope.Body)
    })

    it('should return null if getKVMRedirectionSettingData fails', async () => {
      getSpy.mockResolvedValueOnce(null)
      const result = await device.getKVMRedirectionSettingData()
      expect(result).toBeNull()
    })

    it('should put KVM redirection setting data', async () => {
      sendSpy.mockResolvedValueOnce(putKVMRedirectionSettingDataResponse)
      const data = {
        InstanceID: 'KVMRedirection1',
        ElementName: 'KVM Redirection',
        OptInPolicy: true,
        EnabledByMEBx: true,
        BackToBackFbMode: false,
        Is5900PortEnabled: true,
        SessionTimeout: 0,
        RFBPort: 5900,
        UserConsent: 0,
        UserConsentTimeout: 0,
        ConsentRequired: 0,
        ConsentGranted: false,
        ConsentType: 0,
        RFBPassword: '',
        DefaultScreen: 0,
        InitialDecimationModeForLowRes: 0,
        GreyscalePixelFormatSupported: false,
        UserConsentDisplayTimeout: 0,
        UserConsentDisplayType: 0,
        ZlibControlSupported: false,
        DoubleBufferMode: false,
        DoubleBufferState: false
      }
      const result = await device.putKVMRedirectionSettingData(data)
      expect(sendSpy).toHaveBeenCalled()
      expect(result).toEqual(putKVMRedirectionSettingDataResponse.Envelope.Body)
    })
  })

  describe('WiFi port validation and link preference', () => {
    let getEthernetPortSettingsSpy: MockInstance

    beforeEach(() => {
      getEthernetPortSettingsSpy = vi.spyOn(device, 'getEthernetPortSettings')
    })

    it('should find WiFi port automatically', async () => {
      const mockEnumResponse = {
        Body: {
          PullResponse: {
            Items: {
              AMT_EthernetPortSettings: [
                {
                  InstanceID: 'Intel(r) AMT Ethernet Port Settings 0',
                  PhysicalConnectionType: '0', // Integrated LAN
                  ElementName: 'LAN Port'
                },
                {
                  InstanceID: 'Intel(r) AMT Ethernet Port Settings 1',
                  PhysicalConnectionType: '3', // Wireless LAN
                  ElementName: 'WiFi Port'
                }
              ]
            }
          }
        }
      }
      getEthernetPortSettingsSpy.mockResolvedValue(mockEnumResponse as any)

      const result = await device.findWiFiPort()

      expect(result).not.toBeNull()
      expect(result?.instanceID).toBe('Intel(r) AMT Ethernet Port Settings 1')
      expect(result?.settings.InstanceID).toBe('Intel(r) AMT Ethernet Port Settings 1')
      expect(result?.settings.ElementName).toBe('WiFi Port')
    })

    it('should return null when no WiFi port exists for findWiFiPort', async () => {
      const mockEnumResponse = {
        Body: {
          PullResponse: {
            Items: {
              AMT_EthernetPortSettings: [
                {
                  InstanceID: 'Intel(r) AMT Ethernet Port Settings 0',
                  PhysicalConnectionType: '0' // Only LAN
                },
                {
                  InstanceID: 'Intel(r) AMT Ethernet Port Settings 2',
                  PhysicalConnectionType: '1' // Only LAN
                }
              ]
            }
          }
        }
      }
      getEthernetPortSettingsSpy.mockResolvedValue(mockEnumResponse as any)

      const result = await device.findWiFiPort()

      expect(result).toBeNull()
    })

    it('should auto-detect WiFi port when instanceID not provided', async () => {
      const mockEnumResponse = {
        Body: {
          PullResponse: {
            Items: {
              AMT_EthernetPortSettings: [
                {
                  InstanceID: 'Intel(r) AMT Ethernet Port Settings 0',
                  PhysicalConnectionType: '0'
                },
                {
                  InstanceID: 'Intel(r) AMT Ethernet Port Settings 1',
                  PhysicalConnectionType: '3' // WiFi
                }
              ]
            }
          }
        }
      }
      getEthernetPortSettingsSpy.mockResolvedValue(mockEnumResponse as any)
      getSpy.mockResolvedValue({ Envelope: { Body: { SetLinkPreference_OUTPUT: { ReturnValue: '0' } } } })

      const result = await device.setEthernetLinkPreference(1, 300)

      expect(getSpy).toHaveBeenCalled()
    })

    it('should return null when no WiFi port found for setEthernetLinkPreference', async () => {
      const mockEnumResponse = {
        Body: {
          PullResponse: {
            Items: {
              AMT_EthernetPortSettings: {
                InstanceID: 'Intel(r) AMT Ethernet Port Settings 0',
                PhysicalConnectionType: '0' // Only LAN
              }
            }
          }
        }
      }
      getEthernetPortSettingsSpy.mockResolvedValue(mockEnumResponse as any)

      const result = await device.setEthernetLinkPreference(1, 300)
      expect(result).toEqual(null)
    })

    it('should find a WiFi port and call SetLinkPreference, returning 0 for success', async () => {
      const mockEnumResponse = {
        Body: {
          PullResponse: {
            Items: {
              AMT_EthernetPortSettings: [
                {
                  InstanceID: 'Intel(r) AMT Ethernet Port Settings 0',
                  PhysicalConnectionType: '0', // Integrated LAN
                  ElementName: 'LAN Port'
                },
                {
                  InstanceID: 'Intel(r) AMT Ethernet Port Settings 1',
                  PhysicalConnectionType: '3', // Wireless LAN
                  ElementName: 'WiFi Port'
                }
              ]
            }
          }
        }
      }
      getEthernetPortSettingsSpy.mockResolvedValue(mockEnumResponse as any)
      getSpy.mockResolvedValue({ Envelope: { Body: { SetLinkPreference_OUTPUT: { ReturnValue: 0 } } } })

      const result = await device.setEthernetLinkPreference(1, 300)
      expect(result).toBe(0)
      expect(getSpy).toHaveBeenCalled()
    })
  })

  describe('putWiFiPortConfigurationService', () => {
    const wifiPortConfig = {
      ElementName: 'Intel(r) AMT WiFi Port Configuration Service',
      Name: 'Intel(r) AMT WiFi Port Configuration Service',
      localProfileSynchronizationEnabled: 3,
      UEFIWiFiProfileShareEnabled: 0
    } as any

    it('should return null when Send returns null', async () => {
      sendSpy.mockResolvedValueOnce(null)
      const result = await device.putWiFiPortConfigurationService(wifiPortConfig)
      expect(sendSpy).toHaveBeenCalled()
      expect(result).toBeNull()
    })

    it('should return null when the response has no Envelope', async () => {
      sendSpy.mockResolvedValueOnce({ statusCode: 200 } as any)
      const result = await device.putWiFiPortConfigurationService(wifiPortConfig)
      expect(result).toBeNull()
    })

    it('should return the envelope and preserve the HTTP status code on success', async () => {
      sendSpy.mockResolvedValueOnce({
        Envelope: { Body: { AMT_WiFiPortConfigurationService: wifiPortConfig } },
        statusCode: 200
      } as any)
      const result = await device.putWiFiPortConfigurationService(wifiPortConfig)
      expect(sendSpy).toHaveBeenCalled()
      expect(result).toEqual({
        Body: { AMT_WiFiPortConfigurationService: wifiPortConfig },
        statusCode: 200
      })
    })

    it('should preserve a non-200 status code stamped on a WSMAN fault', async () => {
      sendSpy.mockResolvedValueOnce({
        Envelope: { Body: { Fault: { Reason: { Text: 'Invalid value' } } } },
        statusCode: 400
      } as any)
      const result = await device.putWiFiPortConfigurationService(wifiPortConfig)
      expect(result?.statusCode).toBe(400)
      expect((result?.Body as any)?.Fault?.Reason?.Text).toBe('Invalid value')
    })
  })

  describe('getWiFiPortState', () => {
    it('should return null when enumerate response is null', async () => {
      enumerateSpy.mockResolvedValueOnce(null)
      const result = await device.getWiFiPortState()
      expect(result).toBeNull()
    })

    it('should return the WiFi port envelope when present', async () => {
      const envelope = { Body: { PullResponse: { Items: { CIM_WiFiPort: { InstanceID: 'WiFi Port 0' } } } } }
      enumerateSpy.mockResolvedValueOnce(enumerateResponse)
      pullSpy.mockResolvedValueOnce({ Envelope: envelope })
      const result = await device.getWiFiPortState()
      expect(result).toEqual(envelope)
    })
  })

  describe('addWiFiSettings', () => {
    const wifiEndpointSettings = {
      ElementName: 'home',
      InstanceID: 'Intel(r) AMT:WiFi Endpoint Settings home',
      AuthenticationMethod: 4,
      EncryptionMethod: 4,
      SSID: 'home-ssid',
      Priority: 1,
      PSKPassPhrase: 'P@ssw0rd'
    } as unknown as CIM.Models.WiFiEndpointSettings

    it('should return the ReturnValue on success', async () => {
      sendSpy.mockResolvedValue({ Envelope: { Body: { AddWiFiSettings_OUTPUT: { ReturnValue: 0 } } } })
      const result = await device.addWiFiSettings(wifiEndpointSettings)
      expect(result).toBe(0)
      expect(sendSpy).toHaveBeenCalled()
    })

    it('should return null when send response is null', async () => {
      sendSpy.mockResolvedValue(null)
      const result = await device.addWiFiSettings(wifiEndpointSettings)
      expect(result).toBeNull()
    })

    it('should return null when AddWiFiSettings_OUTPUT is missing', async () => {
      sendSpy.mockResolvedValue({ Envelope: { Body: {} } })
      const result = await device.addWiFiSettings(wifiEndpointSettings)
      expect(result).toBeNull()
    })
  })

  describe('updateWiFiSettings', () => {
    const wifiEndpointSettings = {
      ElementName: 'home',
      InstanceID: 'Intel(r) AMT:WiFi Endpoint Settings home',
      AuthenticationMethod: 4,
      EncryptionMethod: 4,
      SSID: 'home-ssid',
      Priority: 1,
      PSKPassPhrase: 'P@ssw0rd'
    } as unknown as CIM.Models.WiFiEndpointSettings

    it('should return the ReturnValue on success', async () => {
      sendSpy.mockResolvedValue({ Envelope: { Body: { UpdateWiFiSettings_OUTPUT: { ReturnValue: 0 } } } })
      const result = await device.updateWiFiSettings(wifiEndpointSettings)
      expect(result).toBe(0)
      expect(sendSpy).toHaveBeenCalled()
    })

    it('should return null when send response is null', async () => {
      sendSpy.mockResolvedValue(null)
      const result = await device.updateWiFiSettings(wifiEndpointSettings)
      expect(result).toBeNull()
    })

    it('should return null when UpdateWiFiSettings_OUTPUT is missing', async () => {
      sendSpy.mockResolvedValue({ Envelope: { Body: {} } })
      const result = await device.updateWiFiSettings(wifiEndpointSettings)
      expect(result).toBeNull()
    })
  })

  describe('deleteWiFiEndpointSettings', () => {
    it('should return true when delete response is present', async () => {
      deleteSpy.mockResolvedValue({ Envelope: { Body: {} } })
      const result = await device.deleteWiFiEndpointSettings('Intel(r) AMT:WiFi Endpoint Settings home')
      expect(result).toBe(true)
      expect(deleteSpy).toHaveBeenCalled()
    })

    it('should return false when delete response is null', async () => {
      deleteSpy.mockResolvedValue(null)
      const result = await device.deleteWiFiEndpointSettings('Intel(r) AMT:WiFi Endpoint Settings home')
      expect(result).toBe(false)
    })
  })

  describe('addPrivateKey', () => {
    it('should return the created key handle when present', async () => {
      sendSpy.mockResolvedValue({
        Envelope: {
          Body: {
            AddKey_OUTPUT: {
              CreatedKey: {
                ReferenceParameters: {
                  SelectorSet: { Selector: 'private-key-handle' }
                }
              }
            }
          }
        }
      })
      const result = await device.addPrivateKey('dummy-key')
      expect(result).toBe('private-key-handle')
    })

    it('should return null and log error when send response is null', async () => {
      sendSpy.mockResolvedValue(null)
      const result = await device.addPrivateKey('dummy-key')
      expect(result).toBeNull()
    })

    it('should return empty string when key already exists (200 with no CreatedKey)', async () => {
      sendSpy.mockResolvedValue({ statusCode: 200, Envelope: { Body: {} } })
      const result = await device.addPrivateKey('dummy-key')
      expect(result).toBe('')
    })

    it('should return null when no handle and status code is not 200', async () => {
      sendSpy.mockResolvedValue({ statusCode: 400, Envelope: { Body: {} } })
      const result = await device.addPrivateKey('dummy-key')
      expect(result).toBeNull()
    })
  })

  describe('withDeviceLock', () => {
    it('serializes concurrent callers for the same device', async () => {
      const order: number[] = []
      const p1 = device.withDeviceLock(async () => {
        await new Promise<void>((r) => setTimeout(r, 20))
        order.push(1)
      })
      const p2 = device.withDeviceLock(async () => {
        order.push(2)
      })
      await Promise.all([p1, p2])
      expect(order).toEqual([1, 2])
    })

    it('releases the lock when the callback throws', async () => {
      await expect(
        device.withDeviceLock(async () => {
          throw new Error('boom')
        })
      ).rejects.toThrow('boom')

      // A subsequent caller must not be blocked forever
      const result = await device.withDeviceLock(async () => 'ok')
      expect(result).toBe('ok')
    })

    it('allows different devices to run concurrently', async () => {
      const handler2 = new CIRAHandler(new HttpHandler(), 'admin', 'P@ssw0rd')
      const device2 = new DeviceAction(handler2, {} as any)

      const order: number[] = []
      const p1 = device.withDeviceLock(async () => {
        await new Promise<void>((r) => setTimeout(r, 20))
        order.push(1)
      })
      const p2 = device2.withDeviceLock(async () => {
        order.push(2)
      })
      await Promise.all([p1, p2])
      // device2 should not be blocked by device — it runs before device1 finishes
      expect(order).toEqual([2, 1])
    })
  })
})
