/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { vi, type MockInstance } from 'vitest'
import { randomUUID } from 'node:crypto'
import { getAllDevices } from './getAll.js'
import { type Device } from '../../models/models.js'
import { type DataWithCount } from '../../models/Config.js'
import { Environment } from '../../utils/Environment.js'
import { config } from '../../test/helper/config.js'
let req
let res
let statusSpy: MockInstance
let jsonSpy: MockInstance
let endSpy: MockInstance
let mockDevice: Device
let allDevices: Device[]
let getSpy: MockInstance
let getCountSpy: MockInstance

beforeEach(() => {
  Environment.Config = { ...config, power_state_cache_enabled: true }
  mockDevice = {
    guid: randomUUID(),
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
  allDevices = [
    mockDevice,
    {
      ...mockDevice,
      guid: randomUUID(),
      hostname: 'host02.test.com',
      connectionStatus: false
    }
  ]

  req = {
    tenantId: 'tenantId01',
    query: {
      $top: 0,
      $skip: 0
    },
    db: {
      devices: {
        get: vi.fn().mockReturnValue(allDevices),
        getByFriendlyName: vi.fn().mockReturnValue(allDevices),
        getByHostname: vi.fn().mockReturnValue(allDevices),
        getByTags: vi.fn().mockReturnValue(allDevices),
        getCount: vi.fn().mockReturnValue(allDevices.length)
      }
    }
  }
  getSpy = vi.spyOn(req.db.devices, 'get')
  getCountSpy = vi.spyOn(req.db.devices, 'getCount')
  res = {
    status: () => res,
    json: () => res,
    end: () => res
  }
  statusSpy = vi.spyOn(res, 'status')
  endSpy = vi.spyOn(res, 'end')
  jsonSpy = vi.spyOn(res, 'json')
})

async function run200WithCount(expected: DataWithCount): Promise<void> {
  req.query.$count = true
  await getAllDevices(req, res)
  expect(getSpy).toHaveBeenCalledWith(req.query.$top, req.query.$skip, req.tenantId, undefined)
  expect(getCountSpy).toHaveBeenCalledWith(req.tenantId)
  expect(statusSpy).toHaveBeenCalledWith(200)
  expect(jsonSpy).toHaveBeenCalledWith(expected)
  expect(endSpy).toHaveBeenCalled()
}

async function run200WithoutCount(expected: Device[]): Promise<void> {
  await getAllDevices(req, res)
  expect(getCountSpy).not.toHaveBeenCalled()
  expect(statusSpy).toHaveBeenCalledWith(200)
  expect(jsonSpy).toHaveBeenCalledWith(expected)
  expect(endSpy).toHaveBeenCalled()
}

describe('getAll', () => {
  it('should return 200 with devices and count', async () => {
    const expected = {
      data: allDevices,
      totalCount: allDevices.length
    }
    await run200WithCount(expected)
  })
  it('should return 200 with connected devices and count', async () => {
    req.query.status = 1
    const expected = {
      data: allDevices.filter((d) => d.connectionStatus),
      totalCount: allDevices.length
    }
    await run200WithCount(expected)
  })
  it('should return 200 with disconnected devices and count', async () => {
    req.query.status = 0
    const expected = {
      data: allDevices.filter((d) => !d.connectionStatus),
      totalCount: allDevices.length
    }
    await run200WithCount(expected)
  })
  it('should return 200 with no devices on unknown status', async () => {
    req.query.status = 2
    const expected = {
      data: [],
      totalCount: allDevices.length
    }
    await run200WithCount(expected)
  })
  it('should return cached power state when the power state cache is enabled', async () => {
    const withCache = allDevices.map((d) => ({
      ...d,
      powerState: 2,
      osPowerSavingState: 3,
      powerStateUpdatedAt: new Date('2026-01-01T00:00:00Z')
    }))
    req.db.devices.get.mockReturnValue(withCache)
    await run200WithoutCount(withCache)
  })
  it.each([false, true])(
    'should hide previously cached power state when the power state cache is disabled (count: %s)',
    async (withCount) => {
      Environment.Config.power_state_cache_enabled = false
      req.db.devices.get.mockReturnValue(
        allDevices.map((d) => ({
          ...d,
          powerState: 2,
          osPowerSavingState: 3,
          powerStateUpdatedAt: new Date('2026-01-01T00:00:00Z')
        }))
      )
      const expected = allDevices.map((d) => ({
        ...d,
        powerState: null,
        osPowerSavingState: null,
        powerStateUpdatedAt: null
      }))
      if (withCount) {
        await run200WithCount({ data: expected, totalCount: expected.length })
      } else {
        await run200WithoutCount(expected)
      }
    }
  )
  it('should return 200 with devices as a list', async () => {
    await run200WithoutCount(allDevices)
    expect(getSpy).toHaveBeenCalledWith(req.query.$top, req.query.$skip, req.tenantId, undefined)
  })
  it('should get by hostname', async () => {
    req.query.hostname = mockDevice.hostname
    const expected = [mockDevice]
    const spy = vi.spyOn(req.db.devices, 'getByHostname').mockResolvedValue(expected)
    await run200WithoutCount(expected)
    expect(spy).toHaveBeenCalledWith(mockDevice.hostname, req.tenantId)
  })
  it('should get by friendlyName', async () => {
    req.query.friendlyName = mockDevice.friendlyName = 'friendlyName'
    const expected = [mockDevice]
    const spy = vi.spyOn(req.db.devices, 'getByFriendlyName').mockResolvedValue(expected)
    await run200WithoutCount(expected)
    expect(spy).toHaveBeenCalledWith(mockDevice.friendlyName, req.tenantId)
  })
  it('should get by friendlyName', async () => {
    const tags = [
      'tag1',
      'tag2',
      'tag3'
    ]
    const method = 'AND'
    req.query.tags = tags.join(',')
    req.query.method = method
    const expected = [mockDevice]
    const spy = vi.spyOn(req.db.devices, 'getByTags').mockResolvedValue(expected)
    await run200WithoutCount(expected)
    expect(spy).toHaveBeenCalledWith(tags, method, req.query.$top, req.query.$skip, req.tenantId, undefined)
  })
  it('should return 500 on error', async () => {
    getSpy.mockRejectedValue(new Error('expected this'))
    await getAllDevices(req, res)
    expect(statusSpy).toHaveBeenCalledWith(500)
    expect(jsonSpy).not.toHaveBeenCalled()
    expect(endSpy).toHaveBeenCalled()
  })

  describe('hostname get', () => {
    const req = {
      query: {
        hostname: 'test'
      },
      tenantId: '',
      db: {
        devices: {
          getById: () => {}
        }
      }
    } as any

    it('should set status to 200 and get result if device exists in DB', async () => {
      req.db.devices.getByHostname = vi.fn().mockReturnValue([{}])
      await getAllDevices(req, res)
      expect(req.db.devices.getByHostname).toHaveBeenCalledWith(req.query.hostname, req.tenantId)
      expect(statusSpy).toHaveBeenCalledWith(200)
      expect(jsonSpy).toHaveBeenCalledWith([{}])
      expect(endSpy).toHaveBeenCalled()
    })

    it('should set status to 404 if device does not exist in DB', async () => {
      req.db.devices.getByHostname = vi.fn().mockReturnValue([])
      await getAllDevices(req, res)
      expect(req.db.devices.getByHostname).toHaveBeenCalledWith(req.query.hostname, req.tenantId)
      expect(statusSpy).toHaveBeenCalledWith(200)
      expect(jsonSpy).toHaveBeenCalledWith([])
      expect(endSpy).toHaveBeenCalled()
    })

    it('should set status to 500 if error occurs while getting device from DB', async () => {
      req.db.devices.getByHostname = vi.fn().mockImplementation(() => {
        throw new TypeError('fake error')
      })
      await getAllDevices(req, res)
      expect(req.db.devices.getByHostname).toHaveBeenCalledWith(req.query.hostname, req.tenantId)
      expect(statusSpy).toHaveBeenCalledWith(500)
      expect(jsonSpy).not.toHaveBeenCalled()
      expect(endSpy).toHaveBeenCalled()
    })
  })
})
