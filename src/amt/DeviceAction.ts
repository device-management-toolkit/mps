/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { AMT, CIM, IPS, type Common } from '@device-management-toolkit/wsman-messages'
import { type Selector } from '@device-management-toolkit/wsman-messages/WSMan.js'
import { logger, messages } from '../logging/index.js'
import { Certificates, OCRData, type CIRASocket } from '../models/models.js'
import { type CIRAHandler } from './CIRAHandler.js'
import {
  BOOT_SERVICE_STATE_BOTH_OFF,
  BOOT_SERVICE_STATE_RPE_ONLY,
  MAX_RPE_CREDENTIAL_BYTES,
  PLATFORM_ERASE_ALL_SSDS,
  RPE_TLV_PSID,
  RPE_TLV_SSD_PASSWORD
} from '../routes/amt/rpeConstants.js'
import { MPSValidationError } from '../utils/MPSValidationError.js'

// Per-device mutex registry. Keyed by the CIRASocket instance (one per device
// connection) so that concurrent requests to the same device are serialized for
// boot-configuration sequences that must not interleave (sendRPE, bootOptions,
// setAMTFeatures boot-state changes, and power actions).
const deviceLocks = new Map<object, Promise<void>>()

/** Zeroes the supplied credential buffers after encoding. */
export function buildRpeTlvs(
  eraseMask: number,
  credentials: { type: number; value: Buffer }[]
): { encoded: string; count: number } {
  let payload: Buffer | undefined
  try {
    const mask = Buffer.alloc(12)
    mask.writeUInt16LE(0x8086, 0)
    mask.writeUInt16LE(1, 2)
    mask.writeUInt32LE(4, 4)
    mask.writeUInt32LE(eraseMask, 8)
    const params: Buffer[] = [mask]
    for (const { type, value } of credentials) {
      const header = Buffer.alloc(8)
      header.writeUInt16LE(0x8086, 0)
      header.writeUInt16LE(type, 2)
      header.writeUInt32LE(value.length, 4)
      params.push(header, value)
    }
    payload = Buffer.concat(params)
    return { encoded: payload.toString('base64'), count: credentials.length + 1 }
  } finally {
    credentials.forEach(({ value }) => value.fill(0))
    payload?.fill(0)
  }
}

export class DeviceAction {
  ciraHandler: CIRAHandler
  ciraSocket: CIRASocket
  cim: CIM.Messages
  amt: AMT.Messages
  ips: IPS.Messages
  constructor(ciraHandler: CIRAHandler, ciraSocket: CIRASocket) {
    this.ciraHandler = ciraHandler
    this.ciraSocket = ciraSocket
    this.cim = new CIM.Messages()
    this.amt = new AMT.Messages()
    this.ips = new IPS.Messages()
  }

  async getPowerState(): Promise<Common.Models.Pull<CIM.Models.AssociatedPowerManagementService>> {
    logger.silly(`getPowerState ${messages.REQUEST}`)
    let xmlRequestBody = this.cim.ServiceAvailableToElement.Enumerate()
    const result = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    const enumContext: string = result?.Envelope?.Body?.EnumerateResponse?.EnumerationContext
    if (enumContext == null) {
      logger.error(`getPowerState failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }
    xmlRequestBody = this.cim.ServiceAvailableToElement.Pull(enumContext)
    const pullResponse = await this.ciraHandler.Pull<CIM.Models.AssociatedPowerManagementService>(
      this.ciraSocket,
      xmlRequestBody
    )
    logger.silly(`getPowerState ${messages.COMPLETE}`)
    return pullResponse.Envelope.Body
  }

  async getSoftwareIdentity(): Promise<Common.Models.Pull<CIM.Models.SoftwareIdentity>> {
    logger.silly(`getSoftwareIdentity enumeration ${messages.REQUEST}`)
    const result = await this.ciraHandler.Enumerate(this.ciraSocket, this.cim.SoftwareIdentity.Enumerate())
    logger.info('getSoftwareIdentity enumeration result :', JSON.stringify(result, null, '\t'))
    const enumContext: string = result?.Envelope.Body?.EnumerateResponse?.EnumerationContext
    if (enumContext == null) {
      logger.error(`getSoftwareIdentity failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }
    logger.silly(`getSoftwareIdentity pull ${messages.REQUEST}`)
    const pullResponse = await this.ciraHandler.Pull<CIM.Models.SoftwareIdentity>(
      this.ciraSocket,
      this.cim.SoftwareIdentity.Pull(enumContext)
    )
    logger.info('getSoftwareIdentity pullResponse :', JSON.stringify(pullResponse, null, '\t'))
    logger.silly(`getSoftwareIdentity ${messages.COMPLETE}`)
    return pullResponse.Envelope.Body
  }

  async getIpsOptInService(): Promise<IPS.Models.OptInServiceResponse> {
    logger.silly(`getIpsOptInService ${messages.REQUEST}`)
    const xmlRequestBody = this.ips.OptInService.Get()
    const result = await this.ciraHandler.Get<IPS.Models.OptInServiceResponse>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getIpsOptInService ${messages.COMPLETE}`)
    return result.Envelope.Body
  }

  async putIpsOptInService(data: IPS.Models.OptInServiceResponse): Promise<IPS.Models.OptInServiceResponse> {
    logger.silly(`putIpsOptInService ${messages.REQUEST}`)
    const xmlRequestBody = this.ips.OptInService.Put(data)
    const result = await this.ciraHandler.Get<IPS.Models.OptInServiceResponse>(this.ciraSocket, xmlRequestBody)
    logger.silly(`putIpsOptInService ${messages.COMPLETE}`)
    return result.Envelope.Body
  }

  async getRedirectionService(): Promise<AMT.Models.RedirectionResponse> {
    logger.silly(`getRedirectionService ${messages.REQUEST}`)
    const xmlRequestBody = this.amt.RedirectionService.Get()
    const result = await this.ciraHandler.Get<AMT.Models.RedirectionResponse>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getRedirectionService ${messages.COMPLETE}`)
    return result.Envelope.Body
  }

  async setRedirectionService(requestState: AMT.Types.RedirectionService.RequestedState): Promise<any> {
    logger.silly(`setRedirectionService ${messages.REQUEST}`)
    const xmlRequestBody = this.amt.RedirectionService.RequestStateChange(requestState)
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    logger.silly(`setRedirectionService ${messages.COMPLETE}`)
    return result.Envelope.Body
  }

  async putRedirectionService(data: AMT.Models.RedirectionService): Promise<any> {
    logger.silly(`putRedirectionService ${messages.REQUEST}`)
    const xmlRequestBody = this.amt.RedirectionService.Put(data)
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    logger.silly(`putRedirectionService ${messages.COMPLETE}`)
    return result.Envelope.Body
  }

  async getKvmRedirectionSap(): Promise<CIM.Models.KVMRedirectionSAPResponse> {
    logger.silly(`getKvmRedirectionSap ${messages.REQUEST}`)
    const xmlRequestBody = this.cim.KVMRedirectionSAP.Get()
    const result = await this.ciraHandler.Get<CIM.Models.KVMRedirectionSAPResponse>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getKvmRedirectionSap ${messages.COMPLETE}`)
    return result.Envelope.Body
  }

  async setKvmRedirectionSap(requestedState: CIM.Types.KVMRedirectionSAP.RequestedStateInputs): Promise<any> {
    logger.silly(`setKvmRedirectionSap ${messages.REQUEST}`)
    const xmlRequestBody = this.cim.KVMRedirectionSAP.RequestStateChange(requestedState)
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    logger.silly(`setKvmRedirectionSap ${messages.COMPLETE}`)
    return result.Envelope.Body
  }

  async forceBootMode(role: CIM.Types.BootService.Role = 1): Promise<any> {
    logger.silly(`forceBootMode ${messages.REQUEST}`)
    const bootSource = 'Intel(r) AMT: Boot Configuration 0'
    const xmlRequestBody = this.cim.BootService.SetBootConfigRole(bootSource, role)
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    logger.silly(`forceBootMode ${messages.COMPLETE}`)
    return result
  }

  async getBootSettingSource(): Promise<any> {
    logger.silly(`getBootSettingSource ${messages.REQUEST}`)
    const xmlRequestBody = this.cim.BootSourceSetting.Get()
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    logger.silly(`getBootSettingSource ${messages.COMPLETE}`)
    return result
  }

  async changeBootOrder(bootSource?: CIM.Types.BootConfigSetting.InstanceID): Promise<any> {
    logger.silly(`changeBootOrder ${messages.REQUEST}`)
    let xmlRequestBody: string
    if (bootSource == null) {
      xmlRequestBody = this.cim.BootConfigSetting.ChangeBootOrder()
    } else {
      xmlRequestBody = this.cim.BootConfigSetting.ChangeBootOrder(bootSource)
    }
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    logger.silly(`changeBootOrder ${messages.COMPLETE}`)
    return result
  }

  async setBootConfiguration(data: AMT.Models.BootSettingData): Promise<any> {
    logger.silly(`setBootConfiguration ${messages.REQUEST}`)
    const xmlRequestBody = this.amt.BootSettingData.Put(data)
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    logger.silly(`setBootConfiguration ${messages.COMPLETE}`)
    return result.Envelope.Body
  }

  async getBootOptions(): Promise<AMT.Models.BootSettingDataResponse> {
    logger.silly(`getBootOptions ${messages.REQUEST}`)
    const xmlRequestBody = this.amt.BootSettingData.Get()
    const result = await this.ciraHandler.Get<AMT.Models.BootSettingDataResponse>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getBootOptions ${messages.COMPLETE}`)
    return result.Envelope.Body
  }

  async sendPowerAction(powerState: CIM.Types.PowerManagementService.PowerState): Promise<any> {
    logger.silly(`sendPowerAction ${messages.REQUEST}`)
    const xmlToSend = this.cim.PowerManagementService.RequestPowerStateChange(powerState)
    const result = await this.ciraHandler.Get<CIM.Models.PowerActionResponse>(this.ciraSocket, xmlToSend)
    logger.silly(`sendPowerAction ${messages.COMPLETE}`)
    return result.Envelope
  }

  async getSetupAndConfigurationService(): Promise<Common.Models.Envelope<AMT.Models.SetupAndConfigurationService>> {
    logger.silly(`getSetupAndConfigurationService ${messages.REQUEST}`)
    const xmlRequestBody = this.amt.SetupAndConfigurationService.Get()
    const getResponse = await this.ciraHandler.Get<AMT.Models.SetupAndConfigurationService>(
      this.ciraSocket,
      xmlRequestBody
    )
    logger.info('getSetupAndConfigurationService result :', JSON.stringify(getResponse, null, '\t'))
    logger.silly(`getSetupAndConfigurationService ${messages.COMPLETE}`)
    return getResponse.Envelope
  }

  async getGeneralSettings(): Promise<Common.Models.Envelope<AMT.Models.GeneralSettingsResponse>> {
    logger.silly(`getGeneralSettings ${messages.REQUEST}`)
    const xmlRequestBody = this.amt.GeneralSettings.Get()
    const getResponse = await this.ciraHandler.Get<AMT.Models.GeneralSettingsResponse>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getGeneralSettings ${messages.COMPLETE}`)
    return getResponse.Envelope
  }

  async getBootCapabilities(): Promise<Common.Models.Envelope<AMT.Models.BootCapabilities>> {
    logger.silly(`getBootCapabilities ${messages.REQUEST}`)
    const xmlRequestBody = this.amt.BootCapabilities.Get()
    const result = await this.ciraHandler.Get<AMT.Models.BootCapabilities>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getBootCapabilities ${messages.COMPLETE}`)
    return result.Envelope
  }

  // Backward-compatible alias. Prefer getBootCapabilities for new code.
  async getPowerCapabilities(): Promise<Common.Models.Envelope<AMT.Models.BootCapabilities>> {
    return await this.getBootCapabilities()
  }

  /**
   * Acquires a per-device mutual-exclusion lock for the duration of `fn`.
   * All callers for the same device (same CIRASocket) are serialized into a
   * FIFO queue so that multi-step boot-configuration sequences cannot interleave.
   */
  async withDeviceLock<T>(fn: () => Promise<T>): Promise<T> {
    const key = this.ciraSocket as object
    // Each caller chains onto the current tail of the promise queue.
    // `gate` is resolved only when this caller calls `release`, which unblocks
    // the next waiter in the queue.
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const prev = deviceLocks.get(key) ?? Promise.resolve()
    deviceLocks.set(
      key,
      prev.then(() => gate)
    )
    // Wait for all previous holders to finish before proceeding.
    await prev
    try {
      return await fn()
    } finally {
      release()
    }
  }

  async setRPE(isEnabled: boolean): Promise<void> {
    logger.silly(`setRPE ${messages.REQUEST}`)
    const bootOptions = await this.getBootOptions()
    const current = bootOptions.AMT_BootSettingData
    const currentAny = current as any
    // The live RPE toggle is the boolean flag, not the erase mask. Keep the
    // firmware's actual state fields in sync without writing stale capability data
    // back into the boot-setting object.
    if ('RPEEnabled' in currentAny) currentAny.RPEEnabled = isEnabled
    if ('RPE' in currentAny) currentAny.RPE = isEnabled
    await this.setBootConfiguration(current)
    logger.silly(`setRPE ${messages.COMPLETE}`)
  }

  async sendRPE(eraseMask: number, { ssdPassword, psid }: { ssdPassword?: string; psid?: string } = {}): Promise<void> {
    // Defend direct callers that bypass the route's credential validator.
    for (const { name, value } of [
      { name: 'SSD password', value: ssdPassword },
      { name: 'PSID', value: psid }
    ]) {
      if (
        (eraseMask & PLATFORM_ERASE_ALL_SSDS) !== 0 &&
        value != null &&
        Buffer.byteLength(value, 'utf8') > MAX_RPE_CREDENTIAL_BYTES
      ) {
        throw new MPSValidationError(`${name} must not exceed ${MAX_RPE_CREDENTIAL_BYTES} bytes`, 400)
      }
    }
    await this.withDeviceLock(async () => {
      logger.silly(`sendRPE ${messages.REQUEST}`)

      // CSME sentinel bit: 0x10000 maps to ConfigurationDataReset, not a hardware erase target
      const CSME_BIT = 0x10000
      const wantCSMEReset = (eraseMask & CSME_BIT) !== 0
      const tlvMask = eraseMask & ~CSME_BIT

      const xmlIdleMode = this.cim.BootService.RequestStateChange(BOOT_SERVICE_STATE_BOTH_OFF)
      const idleResult = await this.ciraHandler.Send(this.ciraSocket, xmlIdleMode)
      if (idleResult?.Envelope?.Body?.RequestStateChange_OUTPUT?.ReturnValue !== 0) {
        throw new Error(
          `sendRPE RequestStateChange(${BOOT_SERVICE_STATE_BOTH_OFF}) failed: ${JSON.stringify(idleResult?.Envelope?.Body)}`
        )
      }

      let bootOptions = await this.getBootOptions()
      let current = bootOptions.AMT_BootSettingData
      const rpeValue = (current as any).RPEEnabled ?? (current as any).RPE
      const rpeEnabled = rpeValue === true || rpeValue === 'true' || rpeValue === 1 || rpeValue === '1'
      if (!rpeEnabled) {
        await this.setRPE(true)
        bootOptions = await this.getBootOptions()
        current = bootOptions.AMT_BootSettingData
      }

      if (wantCSMEReset && tlvMask === 0) {
        await this.changeBootOrder()
      }

      const xmlRpeMode = this.cim.BootService.RequestStateChange(BOOT_SERVICE_STATE_RPE_ONLY)
      const rscResult = await this.ciraHandler.Send(this.ciraSocket, xmlRpeMode)
      if (rscResult?.Envelope?.Body?.RequestStateChange_OUTPUT?.ReturnValue !== 0) {
        throw new Error(
          `sendRPE RequestStateChange(${BOOT_SERVICE_STATE_RPE_ONLY}) failed: ${JSON.stringify(rscResult?.Envelope?.Body)}`
        )
      }

      // Step 2: Build a strict, schema-safe payload with deterministic values.
      // Avoid carrying mutable values from GET (for example BIOSSetup=true) that can
      // make PUT fail validation on some firmware generations.
      const putBody: any = {
        InstanceID: current.InstanceID,
        ElementName: current.ElementName,
        OwningEntity: current.OwningEntity,
        BIOSPause: false,
        BIOSSetup: false,
        BootMediaIndex: 0,
        ConfigurationDataReset: wantCSMEReset,
        FirmwareVerbosity: 0,
        ForcedProgressEvents: false,
        IDERBootDevice: 0,
        LockKeyboard: false,
        LockPowerButton: false,
        LockResetButton: false,
        LockSleepButton: false,
        PlatformErase: tlvMask !== 0,
        ReflashBIOS: false,
        SecureErase: false,
        UseIDER: false,
        UseSOL: false,
        UseSafeMode: false,
        UserPasswordBypass: false
      }

      if (tlvMask !== 0) {
        const credentials: { type: number; value: Buffer }[] = []
        if ((tlvMask & PLATFORM_ERASE_ALL_SSDS) !== 0) {
          for (const { type, value } of [
            { type: RPE_TLV_PSID, value: psid },
            { type: RPE_TLV_SSD_PASSWORD, value: ssdPassword }
          ]) {
            if (value == null || value === '') continue
            credentials.push({ type, value: Buffer.from(value, 'utf8') })
          }
        }
        const { encoded, count } = buildRpeTlvs(tlvMask, credentials)
        putBody.UefiBootParametersArray = encoded
        putBody.UefiBootNumberOfParams = count
      }

      const xmlPut = this.amt.BootSettingData.Put(putBody as AMT.Models.BootSettingData)
      if (process.env.MPS_RPE_LOG_REDACTED_XML != null && process.env.MPS_RPE_LOG_REDACTED_XML !== '') {
        const redactedXml = xmlPut.replace(
          /(<h:UefiBootParametersArray>)[\s\S]*?(<\/h:UefiBootParametersArray>)/g,
          '$1***$2'
        )
        logger.info(`sendRPE BootSettingData PUT XML (redacted): ${redactedXml}`)
      }
      const putResult = await this.ciraHandler.Send(this.ciraSocket, xmlPut)
      if (putResult?.Envelope?.Body?.Fault) {
        logger.error(`sendRPE BootSettingData PUT failed: ${JSON.stringify(putResult.Envelope.Body.Fault)}`)
        throw new Error(`BootSettingData PUT failed: ${JSON.stringify(putResult.Envelope.Body.Fault)}`)
      }

      // Step 4: Activate boot configuration
      const forceBootResult = await this.forceBootMode(1)
      if (forceBootResult?.Envelope?.Body?.SetBootConfigRole_OUTPUT?.ReturnValue !== 0) {
        throw new Error(`sendRPE SetBootConfigRole failed: ${JSON.stringify(forceBootResult?.Envelope?.Body)}`)
      }

      // Step 5: Determine the appropriate power action by querying live power state.
      // Off states (aligned with Console) → Power On (2):
      //   6  = Off - Hard
      //   8  = Off - Soft (S5)
      //   12 = Off - Soft Graceful
      //   13 = Off - Hard Graceful
      // All other states (On=2, sleeping=3/4/7, unknown/null) → Master Bus Reset (10)
      // so that a connected system is reliably rebooted into the erase sequence.
      const powerStateResult = await this.getPowerState()
      const currentState = powerStateResult?.PullResponse?.Items?.CIM_AssociatedPowerManagementService?.PowerState
      const OFF_STATES = new Set([
        6,
        8,
        12,
        13
      ])
      const action: CIM.Types.PowerManagementService.PowerState = OFF_STATES.has(Number(currentState)) ? 2 : 10
      logger.info(`sendRPE: dispatching power action=${action}`)
      const powerActionResult = await this.sendPowerAction(action)
      if (powerActionResult?.Body?.RequestPowerStateChange_OUTPUT?.ReturnValue !== 0) {
        throw new Error(`sendRPE power action ${action} failed: ${JSON.stringify(powerActionResult?.Body)}`)
      }

      logger.silly(`sendRPE ${messages.COMPLETE}`)
    }) // end withDeviceLock
  }

  async requestUserConsentCode(): Promise<Common.Models.Envelope<IPS.Models.StartOptIn_OUTPUT>> {
    logger.silly(`requestUserConsentCode ${messages.REQUEST}`)
    const xmlRequestBody = this.ips.OptInService.StartOptIn()
    const getResponse = await this.ciraHandler.Get<IPS.Models.StartOptIn_OUTPUT>(this.ciraSocket, xmlRequestBody)
    logger.silly(`requestUserConsentCode ${messages.COMPLETE}`)
    return getResponse.Envelope
  }

  async cancelUserConsentCode(): Promise<Common.Models.Envelope<IPS.Models.CancelOptIn_OUTPUT>> {
    logger.silly(`cancelUserConsentCode ${messages.REQUEST}`)
    const xmlRequestBody = this.ips.OptInService.CancelOptIn()
    const getResponse = await this.ciraHandler.Get<IPS.Models.CancelOptIn_OUTPUT>(this.ciraSocket, xmlRequestBody)
    logger.silly(`cancelUserConsentCode ${messages.COMPLETE}`)
    return getResponse.Envelope
  }

  async sendUserConsentCode(code: number): Promise<Common.Models.Envelope<IPS.Models.SendOptInCode_OUTPUT>> {
    logger.silly(`sendUserConsentCode ${messages.REQUEST}`)
    const xmlRequestBody = this.ips.OptInService.SendOptInCode(code)
    const getResponse = await this.ciraHandler.Get<IPS.Models.SendOptInCode_OUTPUT>(this.ciraSocket, xmlRequestBody)
    logger.silly(`sendUserConsentCode ${messages.COMPLETE}`)
    return getResponse.Envelope
  }

  async getComputerSystemPackage(): Promise<Common.Models.Envelope<CIM.Models.ComputerSystemPackage>> {
    logger.silly(`getComputerSystemPackage ${messages.REQUEST}`)
    const xmlRequestBody = this.cim.ComputerSystemPackage.Get()
    const getResponse = await this.ciraHandler.Get<CIM.Models.ComputerSystemPackage>(this.ciraSocket, xmlRequestBody)
    logger.info('getComputerSystemPackage getResponse :', JSON.stringify(getResponse, null, '\t'))
    logger.silly(`getComputerSystemPackage ${messages.COMPLETE}`)
    return getResponse.Envelope
  }

  async getChassis(): Promise<Common.Models.Envelope<CIM.Models.Chassis>> {
    logger.silly(`getChassis ${messages.REQUEST}`)
    const xmlRequestBody = this.cim.Chassis.Get()
    const getResponse = await this.ciraHandler.Get<CIM.Models.Chassis>(this.ciraSocket, xmlRequestBody)
    logger.info('getChassis getChassis :', JSON.stringify(getResponse, null, '\t'))
    logger.silly(`getChassis ${messages.COMPLETE}`)
    return getResponse.Envelope
  }

  async getCard(): Promise<Common.Models.Envelope<CIM.Models.Card>> {
    logger.silly(`getCard ${messages.REQUEST}`)
    const xmlRequestBody = this.cim.Card.Get()
    const getResponse = await this.ciraHandler.Get<CIM.Models.Card>(this.ciraSocket, xmlRequestBody)
    logger.info('getCard getResponse :', JSON.stringify(getResponse, null, '\t'))
    logger.silly(`getCard ${messages.COMPLETE}`)
    return getResponse.Envelope
  }

  async getBIOSElement(): Promise<Common.Models.Envelope<CIM.Models.BIOSElement>> {
    logger.silly(`getBIOSElement ${messages.REQUEST}`)
    const xmlRequestBody = this.cim.BIOSElement.Get()
    const getResponse = await this.ciraHandler.Get<CIM.Models.BIOSElement>(this.ciraSocket, xmlRequestBody)
    logger.info('getBIOSElement getResponse :', JSON.stringify(getResponse, null, '\t'))
    logger.silly(`getBIOSElement ${messages.COMPLETE}`)
    return getResponse.Envelope
  }

  async getProcessor(): Promise<Common.Models.Envelope<Common.Models.Pull<CIM.Models.Processor>>> {
    logger.silly(`getProcessor ${messages.REQUEST}`)
    let xmlRequestBody = this.cim.Processor.Enumerate()
    const enumResponse = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (enumResponse == null) {
      logger.error(`getProcessor failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }
    xmlRequestBody = this.cim.Processor.Pull(enumResponse.Envelope.Body.EnumerateResponse.EnumerationContext)
    const pullResponse = await this.ciraHandler.Pull<CIM.Models.Processor>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getProcessor ${messages.COMPLETE}`)
    return pullResponse.Envelope
  }

  async getPhysicalMemory(): Promise<Common.Models.Envelope<Common.Models.Pull<CIM.Models.PhysicalMemory>>> {
    logger.silly(`getPhysicalMemory ${messages.REQUEST}`)
    let xmlRequestBody = this.cim.PhysicalMemory.Enumerate()
    const enumResponse = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (enumResponse == null) {
      logger.error(`getPhysicalMemory failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }
    xmlRequestBody = this.cim.PhysicalMemory.Pull(enumResponse.Envelope.Body.EnumerateResponse.EnumerationContext)
    const pullResponse = await this.ciraHandler.Pull<CIM.Models.PhysicalMemory>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getPhysicalMemory ${messages.COMPLETE}`)
    return pullResponse.Envelope
  }

  async getMediaAccessDevice(): Promise<Common.Models.Envelope<Common.Models.Pull<CIM.Models.MediaAccessDevice>>> {
    logger.silly(`getMediaAccessDevice ${messages.REQUEST}`)
    let xmlRequestBody = this.cim.MediaAccessDevice.Enumerate()
    const enumResponse = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (enumResponse == null) {
      logger.error(`getMediaAccessDevice failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }
    xmlRequestBody = this.cim.MediaAccessDevice.Pull(enumResponse.Envelope.Body.EnumerateResponse.EnumerationContext)
    const pullResponse = await this.ciraHandler.Pull<CIM.Models.MediaAccessDevice>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getMediaAccessDevice ${messages.COMPLETE}`)
    return pullResponse.Envelope
  }

  async getPhysicalPackage(): Promise<Common.Models.Envelope<Common.Models.Pull<CIM.Models.PhysicalPackage>>> {
    logger.silly(`getPhysicalPackage ${messages.REQUEST}`)
    let xmlRequestBody = this.cim.PhysicalPackage.Enumerate()
    const enumResponse = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (enumResponse == null) {
      logger.error(`getPhysicalPackage failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }
    xmlRequestBody = this.cim.PhysicalPackage.Pull(enumResponse.Envelope.Body.EnumerateResponse.EnumerationContext)
    const pullResponse = await this.ciraHandler.Pull<CIM.Models.PhysicalPackage>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getPhysicalPackage ${messages.COMPLETE}`)
    return pullResponse.Envelope
  }

  async getSystemPackaging(): Promise<Common.Models.Envelope<Common.Models.Pull<CIM.Models.SystemPackaging>>> {
    logger.silly(`getSystemPackaging ${messages.REQUEST}`)
    let xmlRequestBody = this.cim.SystemPackaging.Enumerate()
    const enumResponse = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (enumResponse == null) {
      logger.error(`getSystemPackaging failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }
    xmlRequestBody = this.cim.SystemPackaging.Pull(enumResponse.Envelope.Body.EnumerateResponse.EnumerationContext)
    const pullResponse = await this.ciraHandler.Pull<CIM.Models.SystemPackaging>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getSystemPackaging ${messages.COMPLETE}`)
    return pullResponse.Envelope
  }

  async getChip(): Promise<Common.Models.Envelope<Common.Models.Pull<CIM.Models.Chip>>> {
    logger.silly(`getChip ${messages.REQUEST}`)
    let xmlRequestBody = this.cim.Chip.Enumerate()
    const enumResponse = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (enumResponse == null) {
      logger.error(`getChip failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }
    xmlRequestBody = this.cim.Chip.Pull(enumResponse.Envelope.Body.EnumerateResponse.EnumerationContext)
    const pullResponse = await this.ciraHandler.Pull<CIM.Models.Chip>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getChip ${messages.COMPLETE}`)
    return pullResponse.Envelope
  }

  async getEventLog(): Promise<Common.Models.Envelope<AMT.Models.MessageLog>> {
    logger.silly(`getEventLog ${messages.REQUEST}`)
    let xmlRequestBody = this.amt.MessageLog.PositionToFirstRecord()
    const response = await this.ciraHandler.Get<{
      PositionToFirstRecord_OUTPUT: {
        IterationIdentifier: string
        ReturnValue: string
      }
    }>(this.ciraSocket, xmlRequestBody)
    if (response == null) {
      logger.error(`failed to get position to first record of AMT_MessageLog. Reason: ${messages.RESPONSE_NULL}`)
      return null
    }
    xmlRequestBody = this.amt.MessageLog.GetRecords(
      Number(response.Envelope.Body.PositionToFirstRecord_OUTPUT.IterationIdentifier)
    )
    const eventLogs = await this.ciraHandler.Get<AMT.Models.MessageLog>(this.ciraSocket, xmlRequestBody)
    logger.info('getEventLog response :', JSON.stringify(eventLogs, null, '\t'))
    logger.silly(`getEventLog ${messages.COMPLETE}`)
    return eventLogs.Envelope
  }

  async getAuditLog(startIndex: number): Promise<AMT.Models.AuditLog_ReadRecords> {
    logger.silly(`getAuditLog ${messages.REQUEST}`)
    const xmlRequestBody = this.amt.AuditLog.ReadRecords(startIndex)
    const getResponse = await this.ciraHandler.Get<AMT.Models.AuditLog_ReadRecords>(this.ciraSocket, xmlRequestBody)
    logger.info('getAuditLog response :', JSON.stringify(getResponse, null, '\t'))

    if (getResponse == null) {
      logger.error(`failed to get audit log. Reason: ${messages.RESPONSE_NULL}`)
      throw new Error('unable to retrieve audit log')
    }
    logger.silly(`getAuditLog ${messages.COMPLETE}`)
    return getResponse.Envelope.Body
  }

  async addAlarmClockOccurrence(alarm: IPS.Models.AlarmClockOccurrence): Promise<any> {
    logger.silly(`addAlarmClockOccurrence ${messages.ALARM_ADD_REQUESTED}`)
    const xmlRequestBody = this.amt.AlarmClockService.AddAlarm(alarm)
    const addResponse = await this.ciraHandler.Get(this.ciraSocket, xmlRequestBody)
    if (addResponse == null) {
      logger.error(`addAlarmClockOccurrence failed. Reason: ${messages.ALARM_ADD_RESPONSE_NULL}`)
      return null
    }
    logger.silly(`addAlarmClockOccurrence ${messages.COMPLETE}`)
    return addResponse.Envelope
  }

  async getAlarmClockOccurrences(): Promise<
    Common.Models.Envelope<Common.Models.Pull<IPS.Models.AlarmClockOccurrence>>
  > {
    logger.silly(`getAlarmClockOccurrences ${messages.REQUEST}`)
    let xmlRequestBody = this.ips.AlarmClockOccurrence.Enumerate()
    const enumResponse = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (enumResponse == null) {
      logger.error(`getAlarmClockOccurrences failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }
    xmlRequestBody = this.ips.AlarmClockOccurrence.Pull(enumResponse.Envelope.Body.EnumerateResponse.EnumerationContext)
    const pullResponse = await this.ciraHandler.Pull<IPS.Models.AlarmClockOccurrence>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getAlarmClockOccurrences ${messages.COMPLETE}`)
    return pullResponse.Envelope
  }

  async deleteAlarmClockOccurrence(selector: Selector): Promise<any> {
    logger.silly(`deleteAlarmClockOccurrence ${messages.DELETE}`)
    const xmlRequestBody = this.ips.AlarmClockOccurrence.Delete(selector)
    const deleteResponse = await this.ciraHandler.Delete(this.ciraSocket, xmlRequestBody)
    if (deleteResponse == null) {
      logger.error(`deleteAlarmClockOccurrences failed. Reason: ${messages.DELETE_RESPONSE_NULL}`)
      return null
    }
    logger.silly(`deleteAlarmClockOccurrences ${messages.COMPLETE}`)
    return deleteResponse.Envelope
  }

  async unprovisionDevice(): Promise<Common.Models.Envelope<any>> {
    logger.debug('Unprovisioning message to AMT')
    const xmlRequestBody = this.amt.SetupAndConfigurationService.Unprovision(1)
    // will there be one?
    const unprovisionResponse = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    return unprovisionResponse.Envelope
  }

  async getOSPowerSavingState(): Promise<Common.Models.Envelope<IPS.Models.PowerManagementService>> {
    logger.silly(`getOSPowerSavingState ${messages.OS_POWER_SAVING_STATE_GET_REQUESTED}`)
    const xmlRequestBody = this.ips.PowerManagementService.Get()
    const result = await this.ciraHandler.Get<IPS.Models.PowerManagementService>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getOSPowerSavingState ${messages.COMPLETE}`)
    return result.Envelope
  }

  async requestOSPowerSavingStateChange(
    OSPowerSavingState: IPS.Types.PowerManagementService.OSPowerSavingState
  ): Promise<Common.Models.Envelope<IPS.Models.RequestOSPowerSavingStateChangeResponse>> {
    logger.silly(`requestOSPowerSavingStateChange ${messages.OS_POWER_SAVING_STATE_CHANGE_REQUESTED}`)
    const xmlRequestBody = this.ips.PowerManagementService.RequestOSPowerSavingStateChange(OSPowerSavingState)
    const result = await this.ciraHandler.Get<IPS.Models.RequestOSPowerSavingStateChangeResponse>(
      this.ciraSocket,
      xmlRequestBody
    )
    logger.silly(`requestOSPowerSavingStateChange ${messages.COMPLETE}`)
    return result.Envelope
  }

  async getConcreteDependency(): Promise<any> {
    let xmlRequestBody = await this.cim.ConcreteDependency.Enumerate()
    const concreteDepEnumResp = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (concreteDepEnumResp == null) {
      logger.error(`getCertificates failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }

    const concreteDepEnumContext = concreteDepEnumResp.Envelope.Body.EnumerateResponse.EnumerationContext
    xmlRequestBody = await this.cim.ConcreteDependency.Pull(concreteDepEnumContext)
    const concreteDepPullResp = await this.ciraHandler.Pull(this.ciraSocket, xmlRequestBody)
    if (concreteDepPullResp == null) {
      return null
    }
    return concreteDepPullResp.Envelope.Body.PullResponse.Items ?? null
  }

  async getpublicKeyCertificates(): Promise<any> {
    let xmlRequestBody = await this.amt.PublicKeyCertificate.Enumerate()
    const pubKeyCertEnumResp = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (pubKeyCertEnumResp == null) {
      logger.error(`getCertificates failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }

    const pubKeyCertEnumContext = pubKeyCertEnumResp.Envelope.Body.EnumerateResponse.EnumerationContext
    xmlRequestBody = await this.amt.PublicKeyCertificate.Pull(pubKeyCertEnumContext)
    const pubKeyCertResponse = await this.ciraHandler.Pull<AMT.Models.PublicKeyCertificate>(
      this.ciraSocket,
      xmlRequestBody
    )
    if (pubKeyCertResponse == null) {
      return null
    }

    return pubKeyCertResponse.Envelope.Body.PullResponse.Items ?? null
  }

  async getPublicPrivateKeyPair(): Promise<any> {
    let xmlRequestBody = await this.amt.PublicPrivateKeyPair.Enumerate()
    const pubPrivKeyPairEnumResp = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (pubPrivKeyPairEnumResp == null) {
      logger.error(`getCertificates failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }

    const pubPrivKeyPairEnumContext = pubPrivKeyPairEnumResp.Envelope.Body.EnumerateResponse.EnumerationContext
    xmlRequestBody = await this.amt.PublicPrivateKeyPair.Pull(pubPrivKeyPairEnumContext)
    const pubPrivKeyPairResponse = await this.ciraHandler.Pull(this.ciraSocket, xmlRequestBody)
    if (pubPrivKeyPairResponse == null) {
      return null
    }

    return pubPrivKeyPairResponse.Envelope.Body.PullResponse.Items ?? null
  }

  async getCIMCredentialContext(): Promise<any> {
    let xmlRequestBody = await this.cim.CredentialContext.Enumerate()
    const cimCredContextEnumResp = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (cimCredContextEnumResp == null) {
      logger.error(`getCertificates failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }

    const cimCredContextEnumContext = cimCredContextEnumResp.Envelope.Body.EnumerateResponse.EnumerationContext
    xmlRequestBody = await this.cim.CredentialContext.Pull(cimCredContextEnumContext)
    const cimCredContextResponse = await this.ciraHandler.Pull(this.ciraSocket, xmlRequestBody)
    if (cimCredContextResponse == null) {
      return null
    }
    return cimCredContextResponse.Envelope.Body.PullResponse.Items ?? null
  }

  async getCertificates(): Promise<Certificates> {
    const concreteDependency = await this.getConcreteDependency()
    const publicKeyCertificates = await this.getpublicKeyCertificates()
    const pubPrivKeyPairResponse = await this.getPublicPrivateKeyPair()
    const cimCredContextResponse = await this.getCIMCredentialContext()

    return {
      ConcreteDependencyResponse: concreteDependency,
      PublicKeyCertificateResponse: publicKeyCertificates,
      PublicPrivateKeyPairResponse: pubPrivKeyPairResponse,
      CIMCredentialContextResponse: cimCredContextResponse
    }
  }

  async addCertificate(cert: string, isTrusted: boolean): Promise<string> {
    let result: any
    let handle: string

    if (isTrusted) {
      const xmlRequestBody = this.amt.PublicKeyManagementService.AddTrustedRootCertificate({ CertificateBlob: cert })
      result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
      if (result == null) {
        logger.error(`addCertificate failed. Reason: ${messages.RESPONSE_NULL}`)
        return null
      }
      handle =
        result.Envelope.Body?.AddTrustedRootCertificate_OUTPUT?.CreatedCertificate?.ReferenceParameters?.SelectorSet
          ?.Selector
    } else {
      const xmlRequestBody = this.amt.PublicKeyManagementService.AddCertificate({ CertificateBlob: cert })
      result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
      if (result == null) {
        logger.error(`addCertificate failed. Reason: ${messages.RESPONSE_NULL}`)
        return null
      }
      handle =
        result.Envelope.Body?.AddCertificate_OUTPUT?.CreatedCertificate?.ReferenceParameters?.SelectorSet?.Selector
    }

    logger.silly(`addCertificate ${messages.COMPLETE}`)
    return handle
  }

  async removeCertificate(handle: string): Promise<boolean> {
    logger.silly(`removeCertificate: ${messages.DELETE}`)

    try {
      // Create selector for the certificate to delete
      const selector: Selector = {
        name: 'InstanceID',
        value: handle
      }

      // Use AMT PublicKeyCertificate to remove the certificate
      const xmlRequestBody = this.amt.PublicKeyCertificate.Delete(selector)
      const result = await this.ciraHandler.Delete(this.ciraSocket, xmlRequestBody)

      if (result == null) {
        logger.error(`removeCertificate failed. Reason: ${messages.DELETE_RESPONSE_NULL}`)
        return false
      }

      logger.silly(`removeCertificate: ${messages.COMPLETE}`)
      return true
    } catch (error) {
      logger.error(`removeCertificate failed. Error: ${error}`)
      return false
    }
  }

  async getBootService(): Promise<any> {
    const xmlRequestBody = this.cim.BootService.Get()
    const result = await this.ciraHandler.Get(this.ciraSocket, xmlRequestBody)
    if (result == null) {
      logger.error(`getBootService failed. Reason: ${messages.RESPONSE_NULL}`)
      return null
    }
    return result.Envelope.Body ?? null
  }

  async getBootSourceSetting(): Promise<any> {
    let xmlRequestBody = this.cim.BootSourceSetting.Enumerate()
    const enumResponse = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (enumResponse == null) {
      logger.error(`GetBootSourceSetting failed. Reason: ${messages.RESPONSE_NULL}`)
      return null
    }
    const enumContext = enumResponse.Envelope.Body.EnumerateResponse.EnumerationContext
    xmlRequestBody = this.cim.BootSourceSetting.Pull(enumContext)
    const result = await this.ciraHandler.Pull(this.ciraSocket, xmlRequestBody)
    if (result == null) {
      logger.error(`GetBootSourceSetting failed. Reason: ${messages.RESPONSE_NULL}`)
      return null
    }
    return result.Envelope.Body.PullResponse
  }

  async getBootSettingData(): Promise<any> {
    const xmlRequestBody = this.amt.BootSettingData.Get()
    const result = await this.ciraHandler.Get(this.ciraSocket, xmlRequestBody)
    if (result == null) {
      logger.error(`getBootSettingData failed. Reason: ${messages.RESPONSE_NULL}`)
      return null
    }
    return result.Envelope.Body ?? null
  }

  async getOCRData(): Promise<OCRData> {
    const bootService = await this.getBootService()
    const bootSourceSettings = await this.getBootSourceSetting()
    const capabilities = await this.getPowerCapabilities()
    const bootData = await this.getBootSettingData()

    return {
      bootService,
      bootSourceSettings,
      capabilities,
      bootData
    }
  }

  async BootServiceStateChange(requestedState: number): Promise<void> {
    logger.silly(`BootServiceStateChange ${messages.REQUEST}`)
    const xmlRequestBody = this.cim.BootService.RequestStateChange(
      requestedState as CIM.Types.BootService.RequestedState
    )
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    if (result == null || result.Envelope?.Body?.RequestStateChange_OUTPUT?.ReturnValue != 0) {
      logger.error(`BootServiceStateChange failed. Reason: ${messages.RESPONSE_NULL}`)
    }
  }

  async getScreenSettingData(): Promise<any> {
    let xmlRequestBody = this.ips.ScreenSettingData.Enumerate()
    const enumResponse = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (enumResponse == null) {
      logger.error(`enumerateScreenSettingData failed. Reason: ${messages.RESPONSE_NULL}`)
      return null
    }
    const enumContext = enumResponse.Envelope.Body.EnumerateResponse.EnumerationContext
    xmlRequestBody = this.ips.ScreenSettingData.Pull(enumContext)
    const result = await this.ciraHandler.Pull(this.ciraSocket, xmlRequestBody)
    if (result == null) {
      logger.error(`pullScreenSettingData failed. Reason: ${messages.RESPONSE_NULL}`)
      return null
    }
    return result.Envelope.Body.PullResponse ?? null
  }

  async getKVMRedirectionSettingData(): Promise<any> {
    const xmlRequestBody = this.ips.KVMRedirectionSettingData.Get()
    const result = await this.ciraHandler.Get(this.ciraSocket, xmlRequestBody)
    if (result == null) {
      logger.error(`getKVMRedirectionSettingData failed. Reason: ${messages.RESPONSE_NULL}`)
      return null
    }
    return result.Envelope.Body ?? null
  }

  async putKVMRedirectionSettingData(data: IPS.Models.KVMRedirectionSettingData): Promise<any> {
    logger.silly(`putKVMRedirectionSettingData ${messages.REQUEST}`)
    const xmlRequestBody = this.ips.KVMRedirectionSettingData.Put(data)
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    logger.silly(`putKVMRedirectionSettingData ${messages.COMPLETE}`)
    return result.Envelope.Body
  }

  async getEthernetPortSettings(): Promise<
    Common.Models.Envelope<Common.Models.Pull<AMT.Models.EthernetPortSettings>>
  > {
    logger.silly(`getEthernetPortSettings ${messages.REQUEST}`)
    let xmlRequestBody = this.amt.EthernetPortSettings.Enumerate()
    const enumResponse = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (enumResponse == null) {
      logger.error(`getEthernetPortSettings failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }
    xmlRequestBody = this.amt.EthernetPortSettings.Pull(enumResponse.Envelope.Body.EnumerateResponse.EnumerationContext)
    const pullResponse = await this.ciraHandler.Pull<AMT.Models.EthernetPortSettings>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getEthernetPortSettings ${messages.COMPLETE}`)
    return pullResponse.Envelope
  }

  async putEthernetPortSettings(
    data: AMT.Models.EthernetPortSettings
  ): Promise<(Common.Models.Envelope<AMT.Models.EthernetPortSettings> & { statusCode?: number }) | null> {
    logger.silly(`putEthernetPortSettings ${messages.REQUEST}`)
    const xmlRequestBody = this.amt.EthernetPortSettings.Put(data)
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    logger.silly(`putEthernetPortSettings ${messages.COMPLETE}`)
    if (result?.Envelope == null) {
      return null
    }
    // Preserve the HTTP status code stamped by CIRAHandler.handleResult so callers
    // can distinguish an AMT-applied change (200) from a WSMAN fault (non-200).
    return { ...result.Envelope, statusCode: result.statusCode }
  }

  async getIPSIEEE8021xSettings(): Promise<
    Common.Models.Envelope<{ IPS_IEEE8021xSettings: IPS.Models.IEEE8021xSettings }>
  > {
    logger.silly(`getIPSIEEE8021xSettings ${messages.REQUEST}`)
    const xmlRequestBody = this.ips.IEEE8021xSettings.Get()
    const result = await this.ciraHandler.Get<{ IPS_IEEE8021xSettings: IPS.Models.IEEE8021xSettings }>(
      this.ciraSocket,
      xmlRequestBody
    )
    logger.silly(`getIPSIEEE8021xSettings ${messages.COMPLETE}`)
    return result?.Envelope ?? null
  }

  async getWiFiEndpointSettings(): Promise<
    Common.Models.Envelope<Common.Models.Pull<CIM.Models.WiFiEndpointSettings>>
  > {
    logger.silly(`getWiFiEndpointSettings ${messages.REQUEST}`)
    let xmlRequestBody = this.cim.WiFiEndpointSettings.Enumerate()
    const enumResponse = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (enumResponse == null) {
      logger.error(`getWiFiEndpointSettings failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }
    xmlRequestBody = this.cim.WiFiEndpointSettings.Pull(enumResponse.Envelope.Body.EnumerateResponse.EnumerationContext)
    const pullResponse = await this.ciraHandler.Pull<CIM.Models.WiFiEndpointSettings>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getWiFiEndpointSettings ${messages.COMPLETE}`)
    return pullResponse.Envelope
  }

  async getCIMIEEE8021xSettings(): Promise<Common.Models.Envelope<Common.Models.Pull<CIM.Models.IEEE8021xSettings>>> {
    logger.silly(`getCIMIEEE8021xSettings ${messages.REQUEST}`)
    let xmlRequestBody = this.cim.IEEE8021xSettings.Enumerate()
    const enumResponse = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (enumResponse == null) {
      logger.error(`getCIMIEEE8021xSettings failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }
    xmlRequestBody = this.cim.IEEE8021xSettings.Pull(enumResponse.Envelope.Body.EnumerateResponse.EnumerationContext)
    const pullResponse = await this.ciraHandler.Pull<CIM.Models.IEEE8021xSettings>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getCIMIEEE8021xSettings ${messages.COMPLETE}`)
    return pullResponse.Envelope
  }

  async getWiFiPortConfigurationService(): Promise<
    Common.Models.Envelope<{ AMT_WiFiPortConfigurationService: AMT.Models.WiFiPortConfigurationService }>
  > {
    logger.silly(`getWiFiPortConfigurationService ${messages.REQUEST}`)
    const xmlRequestBody = this.amt.WiFiPortConfigurationService.Get()
    const result = await this.ciraHandler.Get<{
      AMT_WiFiPortConfigurationService: AMT.Models.WiFiPortConfigurationService
    }>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getWiFiPortConfigurationService ${messages.COMPLETE}`)
    return result?.Envelope ?? null
  }

  async putWiFiPortConfigurationService(data: AMT.Models.WiFiPortConfigurationService): Promise<
    | (Common.Models.Envelope<{ AMT_WiFiPortConfigurationService: AMT.Models.WiFiPortConfigurationService }> & {
        statusCode?: number
      })
    | null
  > {
    logger.silly(`putWiFiPortConfigurationService ${messages.REQUEST}`)
    const xmlRequestBody = this.amt.WiFiPortConfigurationService.Put(data)
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    logger.silly(`putWiFiPortConfigurationService ${messages.COMPLETE}`)
    if (result?.Envelope == null) {
      return null
    }
    // Preserve the HTTP status code stamped by CIRAHandler.handleResult so callers
    // can distinguish an AMT-applied change (200) from a WSMAN fault (non-200).
    return { ...result.Envelope, statusCode: result.statusCode }
  }

  async getWiFiPortState(): Promise<Common.Models.Envelope<Common.Models.Pull<CIM.Models.WiFiPort>>> {
    logger.silly(`getWiFiPortState ${messages.REQUEST}`)
    let xmlRequestBody = this.cim.WiFiPort.Enumerate()
    const enumResponse = await this.ciraHandler.Enumerate(this.ciraSocket, xmlRequestBody)
    if (enumResponse == null) {
      logger.error(`getWiFiPortState failed. Reason: ${messages.ENUMERATION_RESPONSE_NULL}`)
      return null
    }
    xmlRequestBody = this.cim.WiFiPort.Pull(enumResponse.Envelope.Body.EnumerateResponse.EnumerationContext)
    const pullResponse = await this.ciraHandler.Pull<CIM.Models.WiFiPort>(this.ciraSocket, xmlRequestBody)
    logger.silly(`getWiFiPortState ${messages.COMPLETE}`)
    return pullResponse.Envelope
  }

  async wiFiRequestStateChange(requestedState: CIM.Types.WiFiPort.RequestedState): Promise<any> {
    logger.silly(`wiFiRequestStateChange ${messages.REQUEST}`)
    const xmlRequestBody = this.cim.WiFiPort.RequestStateChange(requestedState)
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    logger.silly(`wiFiRequestStateChange ${messages.COMPLETE}`)
    return result?.Envelope?.Body ?? null
  }

  async addWiFiSettings(
    wifiEndpointSettings: CIM.Models.WiFiEndpointSettings,
    ieee8021xSettings?: CIM.Models.IEEE8021xSettings,
    clientCredential?: string,
    caCredential?: string
  ): Promise<number | null> {
    logger.silly(`addWiFiSettings ${messages.REQUEST}`)
    const selector: Selector = { name: 'Name', value: 'WiFi Endpoint 0' }
    const xmlRequestBody = this.amt.WiFiPortConfigurationService.AddWiFiSettings(
      wifiEndpointSettings,
      selector,
      ieee8021xSettings,
      clientCredential,
      caCredential
    )
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    logger.silly(`addWiFiSettings ${messages.COMPLETE}`)
    const body = result?.Envelope?.Body as { AddWiFiSettings_OUTPUT?: { ReturnValue?: number } } | null
    return body?.AddWiFiSettings_OUTPUT?.ReturnValue ?? null
  }

  async addPrivateKey(keyBlob: string): Promise<string | null> {
    logger.silly(`addPrivateKey ${messages.REQUEST}`)
    const xmlRequestBody = this.amt.PublicKeyManagementService.AddKey(keyBlob)
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    if (result == null) {
      logger.error(`addPrivateKey failed. Reason: ${messages.RESPONSE_NULL}`)
      return null
    }
    logger.silly(`addPrivateKey ${messages.COMPLETE}`)
    const handle = result.Envelope?.Body?.AddKey_OUTPUT?.CreatedKey?.ReferenceParameters?.SelectorSet?.Selector
    if (handle != null) {
      return handle
    }
    if (result.statusCode === 200) {
      return ''
    }
    return null
  }

  /**
   * Updates an existing WiFi profile via AMT_WiFiPortConfigurationService.UpdateWiFiSettings.
   * The profile to update is identified by wifiEndpointSettings.InstanceID (the profile name
   * cannot be changed).
   * @returns the UpdateWiFiSettings ReturnValue (0 = success), or null when no response.
   */
  async updateWiFiSettings(
    wifiEndpointSettings: CIM.Models.WiFiEndpointSettings,
    ieee8021xSettings?: CIM.Models.IEEE8021xSettings,
    clientCredential?: string,
    caCredential?: string
  ): Promise<number | null> {
    logger.silly(`updateWiFiSettings ${messages.REQUEST}`)
    const xmlRequestBody = this.amt.WiFiPortConfigurationService.UpdateWiFiSettings(
      wifiEndpointSettings,
      ieee8021xSettings,
      clientCredential,
      caCredential
    )
    const result = await this.ciraHandler.Send(this.ciraSocket, xmlRequestBody)
    logger.silly(`updateWiFiSettings ${messages.COMPLETE}`)
    const body = result?.Envelope?.Body as { UpdateWiFiSettings_OUTPUT?: { ReturnValue?: number } } | null
    return body?.UpdateWiFiSettings_OUTPUT?.ReturnValue ?? null
  }

  /**
   * Deletes a WiFi profile identified by its CIM_WiFiEndpointSettings InstanceID.
   * @returns true when the delete request was accepted by the device.
   */
  async deleteWiFiEndpointSettings(instanceID: string): Promise<boolean> {
    logger.silly(`deleteWiFiEndpointSettings ${messages.REQUEST}`)
    const selector: Selector = { name: 'InstanceID', value: instanceID }
    const xmlRequestBody = this.cim.WiFiEndpointSettings.Delete(selector)
    const result = await this.ciraHandler.Delete(this.ciraSocket, xmlRequestBody)
    logger.silly(`deleteWiFiEndpointSettings ${messages.COMPLETE}`)
    return result != null
  }

  /**
   * Finds the first WiFi port by checking PhysicalConnectionType
   * @returns Object with instanceID and full port settings, or null if none found
   */
  async findWiFiPort(): Promise<{ instanceID: string; settings: any } | null> {
    logger.silly('findWiFiPort: searching for WiFi port')
    try {
      const enumResult = await this.getEthernetPortSettings()
      if (enumResult?.Body?.PullResponse?.Items == null) {
        logger.error('findWiFiPort: No ethernet port settings found')
        return null
      }

      const settings: any = (enumResult.Body.PullResponse.Items as any).AMT_EthernetPortSettings
      if (settings == null) {
        logger.error('findWiFiPort: AMT_EthernetPortSettings not found in response')
        return null
      }

      const ports = Array.isArray(settings) ? settings : [settings]

      // Find the WiFi port by InstanceID (Intel(r) AMT Ethernet Port Settings 1)
      const wifiPort = ports.find((port: any) => port.InstanceID === 'Intel(r) AMT Ethernet Port Settings 1')

      if (wifiPort == null) {
        logger.error('findWiFiPort: No WiFi port found')
        return null
      }

      logger.silly(`findWiFiPort: Found WiFi port ${wifiPort.InstanceID}`)
      return {
        instanceID: wifiPort.InstanceID,
        settings: wifiPort
      }
    } catch (err) {
      logger.error(`findWiFiPort error: ${(err as Error).message}`)
      return null
    }
  }

  async setEthernetLinkPreference(
    linkPreference: AMT.Types.EthernetPortSettings.LinkPreference,
    timeoutSeconds: number
  ): Promise<number | null> {
    logger.silly(`setEthernetLinkPreference ${messages.REQUEST}`)

    // Check the availibilty of the WiFi port
    const wifiPortInfo = await this.findWiFiPort()
    if (wifiPortInfo == null) {
      const errorMsg =
        'No WiFi port found on this device. SetLinkPreference requires the WiFi InstanceID "Intel(r) AMT Ethernet Port Settings 1".'
      logger.error(`setEthernetLinkPreference: ${errorMsg}`)
      return null
    }
    logger.info(`setEthernetLinkPreference: WiFi port: ${wifiPortInfo.instanceID}`)

    const xmlRequestBody = this.amt.EthernetPortSettings.SetLinkPreference(
      linkPreference,
      timeoutSeconds,
      wifiPortInfo.instanceID
    )
    const result = await this.ciraHandler.Get(this.ciraSocket, xmlRequestBody)
    const body = result?.Envelope?.Body as { SetLinkPreference_OUTPUT?: { ReturnValue?: number } } | null
    const returnValue = body?.SetLinkPreference_OUTPUT?.ReturnValue

    return returnValue ?? -1
  }
}
