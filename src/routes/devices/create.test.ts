/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { vi, type MockInstance } from 'vitest'
import { randomUUID } from 'node:crypto'
import { insertDevice } from './create.js'
import { MPSValidationError } from '../../utils/MPSValidationError.js'
import { type Device } from '../../models/models.js'
import { Environment } from '../../utils/Environment.js'
import { config } from '../../test/helper/config.js'
let req
let res
let statusSpy: MockInstance
let jsonSpy: MockInstance
let endSpy: MockInstance
let mockDevice: Device
let reqDevice: any

beforeEach(() => {
  Environment.Config = { ...config, power_state_cache_enabled: true }
  const guid = randomUUID()
  const tenantId = 'tenantId01'
  const connectionStatus = true
  mockDevice = {
    guid,
    tenantId,
    connectionStatus,
    hostname: 'host01.test.com',
    mpsInstance: '',
    tags: [],
    mpsusername: 'userName01',
    friendlyName: null,
    dnsSuffix: null,
    lastConnected: null,
    lastSeen: null,
    lastDisconnected: null,
    deviceInfo: {
      fwVersion: '16.1',
      fwBuild: '1111',
      fwSku: '16392',
      features: '',
      currentMode: '0',
      ipAddress: '',
      lastUpdated: null
    }
  }
  reqDevice = {
    guid,
    tenantId,
    connectionStatus,
    hostname: 'host02.test.com',
    mpsusername: 'userName02',
    tags: ['tag01', 'tag02'],
    friendlyName: 'frienleName02'
  }
  req = {
    db: {
      devices: {
        getById: vi.fn(),
        insert: vi.fn().mockImplementation(async (device) => device),
        update: vi.fn().mockImplementation(async (device) => device)
      }
    },
    body: {}
  }
  res = {
    status: () => res,
    json: () => res,
    end: () => res
  }
  statusSpy = vi.spyOn(res, 'status')
  endSpy = vi.spyOn(res, 'end')
  jsonSpy = vi.spyOn(res, 'json')
})

describe('create', () => {
  it('should hide a previously cached power state in the response when the power state cache is disabled', async () => {
    Environment.Config.power_state_cache_enabled = false
    req.body = reqDevice
    req.db.devices.getById.mockResolvedValueOnce({
      ...mockDevice,
      powerState: 2,
      osPowerSavingState: 3,
      powerStateUpdatedAt: new Date('2026-01-01T00:00:00Z')
    })
    await insertDevice(req, res)
    expect(statusSpy).toHaveBeenCalledWith(200)
    expect(jsonSpy).toHaveBeenCalledWith({
      ...mockDevice,
      ...reqDevice,
      powerState: null,
      osPowerSavingState: null,
      powerStateUpdatedAt: null
    })
  })
  it('should update device and return 200 if device exists', async () => {
    const expectedDevice = {
      ...mockDevice,
      ...reqDevice
    }
    req.body = reqDevice
    req.db.devices.getById.mockResolvedValueOnce(mockDevice)
    await insertDevice(req, res)
    expect(req.db.devices.getById).toHaveBeenCalledWith(reqDevice.guid, reqDevice.tenantId)
    expect(req.db.devices.update).toHaveBeenCalledWith(expectedDevice)
    expect(statusSpy).toHaveBeenCalledWith(200)
    expect(jsonSpy).toHaveBeenCalledWith(expectedDevice)
  })

  it('should insert device and return 201 if device when device not exist', async () => {
    req.body = reqDevice
    req.db.devices.getById.mockResolvedValueOnce(null)
    await insertDevice(req, res)
    expect(req.db.devices.getById).toHaveBeenCalledWith(reqDevice.guid, reqDevice.tenantId)
    expect(req.db.devices.insert).toHaveBeenCalledWith(reqDevice)
    expect(statusSpy).toHaveBeenCalledWith(201)
    expect(jsonSpy).toHaveBeenCalledWith(reqDevice)
  })

  it('should handle MPSValidationError', async () => {
    const err = new MPSValidationError('errorMessage', 100, 'errorName')
    const expectedErr = {
      error: err.name,
      message: err.message
    }
    req.body = reqDevice
    req.db.devices.getById.mockRejectedValueOnce(err)
    await insertDevice(req, res)
    expect(req.db.devices.getById).toHaveBeenCalledWith(reqDevice.guid, reqDevice.tenantId)
    expect(statusSpy).toHaveBeenCalledWith(err.status)
    expect(jsonSpy).toHaveBeenCalledWith(expectedErr)
  })

  it('should handle other error', async () => {
    const err = new Error('errorMessage')
    req.body = reqDevice
    req.db.devices.getById.mockRejectedValueOnce(err)
    await insertDevice(req, res)
    expect(req.db.devices.getById).toHaveBeenCalledWith(reqDevice.guid, reqDevice.tenantId)
    expect(statusSpy).toHaveBeenCalledWith(500)
    expect(jsonSpy).not.toHaveBeenCalled()
    expect(endSpy).toHaveBeenCalled()
  })
})
