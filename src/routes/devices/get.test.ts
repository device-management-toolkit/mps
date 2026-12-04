/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { vi, type MockInstance } from 'vitest'
import { randomUUID } from 'node:crypto'
import { getDevice } from './get.js'
import { type Device } from '../../models/models.js'
import { Environment } from '../../utils/Environment.js'
import { config } from '../../test/helper/config.js'
let req
let res
let statusSpy: MockInstance
let jsonSpy: MockInstance
let endSpy: MockInstance
let getByIdSpy: MockInstance
let mockDevice: Device

beforeEach(() => {
  Environment.Config = { ...config, power_state_cache_enabled: true }
  const guid = randomUUID()
  mockDevice = {
    guid,
    tenantId: '',
    hostname: 'host01.test.com',
    mpsInstance: '',
    tags: [],
    connectionStatus: true,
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
  req = {
    params: { guid },
    db: {
      devices: {
        getById: vi.fn()
      }
    }
  }
  res = {
    status: () => res,
    json: () => res,
    end: () => res
  }
  statusSpy = vi.spyOn(res, 'status')
  endSpy = vi.spyOn(res, 'end')
  jsonSpy = vi.spyOn(res, 'json')
  getByIdSpy = vi.spyOn(req.db.devices, 'getById')
})

async function run200(): Promise<void> {
  getByIdSpy.mockResolvedValue(mockDevice)
  await getDevice(req, res)
  expect(getByIdSpy).toHaveBeenCalledWith(req.params.guid)
  expect(statusSpy).toHaveBeenCalledWith(200)
  expect(jsonSpy).toHaveBeenCalledWith(mockDevice)
  expect(endSpy).toHaveBeenCalled()
}

async function run204(): Promise<void> {
  getByIdSpy.mockResolvedValue(mockDevice)
  await getDevice(req, res)
  expect(getByIdSpy).toHaveBeenCalledWith(req.params.guid)
  expect(statusSpy).toHaveBeenCalledWith(204)
  expect(jsonSpy).not.toHaveBeenCalled()
  expect(endSpy).toHaveBeenCalled()
}

describe('get', () => {
  it('should return 200 with device if exists and req tenantId matches', async () => {
    mockDevice.tenantId = 'tenantId'
    req.tenantId = mockDevice.tenantId
    await run200()
  })

  it('should return the cached power state when the power state cache is enabled', async () => {
    mockDevice = {
      ...mockDevice,
      tenantId: 'tenantId',
      powerState: 2,
      osPowerSavingState: 3,
      powerStateUpdatedAt: new Date('2026-01-01T00:00:00Z')
    }
    req.tenantId = mockDevice.tenantId
    await run200()
  })

  it('should hide a previously cached power state when the power state cache is disabled', async () => {
    Environment.Config.power_state_cache_enabled = false
    mockDevice = {
      ...mockDevice,
      tenantId: 'tenantId',
      powerState: 2,
      osPowerSavingState: 3,
      powerStateUpdatedAt: new Date('2026-01-01T00:00:00Z')
    }
    req.tenantId = mockDevice.tenantId
    getByIdSpy.mockResolvedValue(mockDevice)
    await getDevice(req, res)
    expect(statusSpy).toHaveBeenCalledWith(200)
    expect(jsonSpy).toHaveBeenCalledWith({
      ...mockDevice,
      powerState: null,
      osPowerSavingState: null,
      powerStateUpdatedAt: null
    })
  })

  it('should return 200 with device if exists and query tenantId matches', async () => {
    mockDevice.tenantId = 'tenantId'
    req.query = { tenantId: mockDevice.tenantId }
    await run200()
  })

  it('should return 204 and empty if tenantId not set, not in req, no query', async () => {
    await run204()
  })

  it('should return 204 and empty if tenantId not set, not in req, not in query', async () => {
    req.query = { otherQueryParam: 'whocares' }
    await run204()
  })

  it('should return 204 and empty if exists but req tenantId does not match', async () => {
    mockDevice.tenantId = 'tenantId'
    req.tenantId = 'notTheRightTenantId'
    getByIdSpy.mockResolvedValue(mockDevice)
    await run204()
  })
  it('should return 204 and empty if exists and query tenantId does not match', async () => {
    mockDevice.tenantId = 'tenantId'
    req.query = { tenantId: 'notTheRightTenantId' }
    await run204()
  })

  it('should set status to 404 if device does not exist in DB', async () => {
    getByIdSpy.mockResolvedValue(null)
    await getDevice(req, res)
    expect(statusSpy).toHaveBeenCalledWith(404)
    expect(jsonSpy).not.toHaveBeenCalled()
    expect(endSpy).toHaveBeenCalled()
  })

  it('should set status to 500 if error occurs while getting device from DB', async () => {
    getByIdSpy.mockRejectedValue(new Error('this is expected'))
    await getDevice(req, res)
    expect(statusSpy).toHaveBeenCalledWith(500)
    expect(jsonSpy).not.toHaveBeenCalled()
    expect(endSpy).toHaveBeenCalled()
  })
})
