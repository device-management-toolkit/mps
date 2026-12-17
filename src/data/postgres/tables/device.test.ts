/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { vi, type MockInstance } from 'vitest'
import { DeviceTable } from './device.js'
import { type Device } from '../../../models/models.js'
import PostgresDb from '../index.js'
import { MPSValidationError } from '../../../utils/MPSValidationError.js'
import { Environment } from '../../../utils/Environment.js'

const POWER_STATE_COLUMNS =
  'powerstate as "powerState", ospowersavingstate as "osPowerSavingState", powerstateupdatedat as "powerStateUpdatedAt"'
const NULL_POWER_STATE_COLUMNS = 'NULL as "powerState", NULL as "osPowerSavingState", NULL as "powerStateUpdatedAt"'

describe('device tests', () => {
  let db: PostgresDb
  let deviceTable: DeviceTable
  let querySpy: MockInstance
  beforeEach(() => {
    db = new PostgresDb('')
    deviceTable = new DeviceTable(db)
    querySpy = vi.spyOn(deviceTable.db, 'query')
    Environment.Config = { power_state_cache_enabled: true } as any
  })
  afterEach(() => {
    vi.clearAllMocks()
    Environment.Config = null
  })

  describe('when power_state_cache_enabled is off', () => {
    const noRows = { rows: [], command: '', fields: null, rowCount: 0, oid: 0 }
    beforeEach(() => {
      Environment.Config = { power_state_cache_enabled: false } as any
      querySpy.mockResolvedValue(noRows)
    })

    test.each([
      ['get', async () => await deviceTable.get()],
      ['getById with a tenant', async () => await deviceTable.getById('guid', 'tenant')],
      ['getById without a tenant', async () => await deviceTable.getById('guid')],
      ['getByHostname', async () => await deviceTable.getByHostname('host')],
      ['getByFriendlyName', async () => await deviceTable.getByFriendlyName('name')],
      ['getByTags AND', async () => await deviceTable.getByTags(['tag'], 'AND')],
      ['getByTags OR', async () => await deviceTable.getByTags(['tag'], 'OR')]
    ])('%s should not read the power state columns', async (_name, run) => {
      await run()
      const sql: string = querySpy.mock.calls[0][0]
      expect(sql).toContain(NULL_POWER_STATE_COLUMNS)
      expect(sql).not.toContain('powerstate')
    })

    test('should not read the power state columns when the config is not loaded', async () => {
      Environment.Config = null
      await deviceTable.getById('guid')
      expect(querySpy.mock.calls[0][0]).not.toContain('powerstate')
    })
  })

  test('should get a count of zero when no devices', async () => {
    querySpy.mockResolvedValueOnce({ rows: [{ total_count: 0 }], command: '', fields: null, rowCount: 0, oid: 0 })
    const count: number = await deviceTable.getCount()
    expect(count).toBe(0)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
    SELECT count(*) OVER() AS total_count 
    FROM devices
    WHERE tenantid = $1`,
      ['']
    )
  })

  test('should get a count of one when tenantId and device exist', async () => {
    querySpy.mockResolvedValueOnce({ rows: [{ total_count: 1 }], command: '', fields: null, rowCount: 0, oid: 0 })
    const count: number = await deviceTable.getCount('tenantId')
    expect(count).toBe(1)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
    SELECT count(*) OVER() AS total_count 
    FROM devices
    WHERE tenantid = $1`,
      ['tenantId']
    )
  })

  test('should get an empty array when no devices', async () => {
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 0, oid: 0 })
    const device: Device[] = await deviceTable.get()
    expect(device.length).toBe(0)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
    SELECT 
      guid as "guid",
      hostname as "hostname",
      tags as "tags",
      mpsinstance as "mpsInstance",
      connectionstatus as "connectionStatus",
      mpsusername as "mpsusername",
      tenantid as "tenantId",
      friendlyname as "friendlyName",
      dnssuffix as "dnsSuffix",
      deviceinfo as "deviceInfo",
      ${POWER_STATE_COLUMNS}
    FROM devices
    WHERE tenantid = $3 
    ORDER BY guid 
    LIMIT $1 OFFSET $2`,
      [
        25,
        0,
        ''
      ]
    )
  })

  test('Should get an array of one when a device exist', async () => {
    const device = {
      guid: '4c4c4544-004b-4210-8033-b6c04f504633',
      hostname: 'hostname',
      tags: null,
      mpsInstance: 'localhost',
      connectionStatus: false,
      mpsusername: 'admin',
      tenantId: null
    }
    querySpy.mockResolvedValueOnce({ rows: [device], command: '', fields: null, rowCount: 0, oid: 0 })
    const devices: Device[] = await deviceTable.get(25, 0, 'tenantId')
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
    SELECT 
      guid as "guid",
      hostname as "hostname",
      tags as "tags",
      mpsinstance as "mpsInstance",
      connectionstatus as "connectionStatus",
      mpsusername as "mpsusername",
      tenantid as "tenantId",
      friendlyname as "friendlyName",
      dnssuffix as "dnsSuffix",
      deviceinfo as "deviceInfo",
      ${POWER_STATE_COLUMNS}
    FROM devices
    WHERE tenantid = $3 
    ORDER BY guid 
    LIMIT $1 OFFSET $2`,
      [
        25,
        0,
        'tenantId'
      ]
    )
    expect(devices.length).toBe(1)
    expect(devices[0]).toBe(device)
  })

  test('Should get null when called with Id and no device exist', async () => {
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 0, oid: 0 })
    const device: Device = await deviceTable.getById('4c4c4544-004b-4210-8033-b6c04f504633')
    expect(device).toBe(null)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `SELECT
      guid as "guid",
      hostname as "hostname",
      tags as "tags",
      mpsinstance as "mpsInstance",
      connectionstatus as "connectionStatus",
      mpsusername as "mpsusername",
      tenantid as "tenantId",
      friendlyname as "friendlyName",
      dnssuffix as "dnsSuffix",
      lastconnected as "lastConnected",
      lastseen as "lastSeen",
      lastdisconnected as "lastDisconnected",
      deviceinfo as "deviceInfo",
      ${POWER_STATE_COLUMNS}
      FROM devices 
      WHERE guid = $1`,
      ['4c4c4544-004b-4210-8033-b6c04f504633']
    )
  })

  test('should get count of connected devices when exists', async () => {
    querySpy.mockResolvedValueOnce({ rows: [{ connected_count: 10 }], command: '', fields: null, rowCount: 0, oid: 0 })
    const connectedCount = await deviceTable.getConnectedDevices()
    expect(querySpy).toHaveBeenCalledWith(
      `
      SELECT count(*) OVER() AS connected_count 
      FROM devices
      WHERE tenantid = $1 and connectionstatus = true`,
      ['']
    )
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(connectedCount).toBe(10)
  })

  test('should get ZERO connected devices when non connected', async () => {
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 0, oid: 0 })
    const connectedCount = await deviceTable.getConnectedDevices()
    expect(querySpy).toHaveBeenCalledWith(
      `
      SELECT count(*) OVER() AS connected_count 
      FROM devices
      WHERE tenantid = $1 and connectionstatus = true`,
      ['']
    )
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(connectedCount).toBe(0)
  })

  test('should get a device by guid when exist', async () => {
    const device = {
      guid: '4c4c4544-004b-4210-8033-b6c04f504633',
      hostname: 'hostname',
      tags: null,
      mpsInstance: 'localhost',
      connectionStatus: false,
      mpsusername: 'admin',
      tenantId: null
    }
    querySpy.mockResolvedValueOnce({ rows: [device], command: '', fields: null, rowCount: 1, oid: 0 })
    const result: Device = await deviceTable.getById('4c4c4544-004b-4210-8033-b6c04f504633', 'tenantId')
    expect(result).toBe(device)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `SELECT
    guid as "guid",
    hostname as "hostname",
    tags as "tags",
    mpsinstance as "mpsInstance",
    connectionstatus as "connectionStatus",
    mpsusername as "mpsusername",
    tenantid as "tenantId",
    friendlyname as "friendlyName",
    dnssuffix as "dnsSuffix",
    lastconnected as "lastConnected",
    lastseen as "lastSeen",
    lastdisconnected as "lastDisconnected",
    deviceinfo as "deviceInfo",
    ${POWER_STATE_COLUMNS}
    FROM devices 
    WHERE guid = $1 and tenantid = $2`,
      ['4c4c4544-004b-4210-8033-b6c04f504633', 'tenantId']
    )
  })

  test('should get a device by hostname when exist', async () => {
    const device = {
      guid: '4c4c4544-004b-4210-8033-b6c04f504633',
      hostname: 'hostname',
      tags: null,
      mpsInstance: 'localhost',
      connectionStatus: false,
      mpsusername: 'admin',
      tenantId: null
    }
    querySpy.mockResolvedValueOnce({ rows: [device], command: '', fields: null, rowCount: 1, oid: 0 })
    const result: Device[] = await deviceTable.getByHostname('hostname', 'tenantId')
    expect(result[0]).toBe(device)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
    SELECT
      guid as "guid",
      hostname as "hostname",
      tags as "tags",
      mpsinstance as "mpsInstance",
      connectionstatus as "connectionStatus",
      mpsusername as "mpsusername",
      tenantid as "tenantId",
      friendlyname as "friendlyName",
      dnssuffix as "dnsSuffix",
      deviceinfo as "deviceInfo",
      ${POWER_STATE_COLUMNS}
    FROM devices 
    WHERE hostname = $1 and tenantid = $2`,
      ['hostname', 'tenantId']
    )
  })

  test('Should get null when called with hostname and no device exist', async () => {
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 0, oid: 0 })
    const devices: Device[] = await deviceTable.getByHostname('hostname')
    expect(devices.length).toBe(0)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
    SELECT
      guid as "guid",
      hostname as "hostname",
      tags as "tags",
      mpsinstance as "mpsInstance",
      connectionstatus as "connectionStatus",
      mpsusername as "mpsusername",
      tenantid as "tenantId",
      friendlyname as "friendlyName",
      dnssuffix as "dnsSuffix",
      deviceinfo as "deviceInfo",
      ${POWER_STATE_COLUMNS}
    FROM devices 
    WHERE hostname = $1 and tenantid = $2`,
      ['hostname', '']
    )
  })

  test('should get a device by friendlyName when exist', async () => {
    const device = {
      guid: '4c4c4544-004b-4210-8033-b6c04f504633',
      hostname: 'hostname',
      friendlyName: 'friendlyName',
      tags: null,
      mpsInstance: 'localhost',
      connectionStatus: false,
      mpsusername: 'admin',
      tenantId: null
    }
    querySpy.mockResolvedValueOnce({ rows: [device], command: '', fields: null, rowCount: 1, oid: 0 })
    const result: Device[] = await deviceTable.getByFriendlyName(device.friendlyName, device.tenantId)
    expect(result[0]).toBe(device)
    expect(querySpy).toHaveBeenCalledTimes(1)
  })

  test('should get a device by friendlyName when exist and tennantId is not provided', async () => {
    const device = {
      guid: '4c4c4544-004b-4210-8033-b6c04f504633',
      hostname: 'hostname',
      friendlyName: 'friendlyName',
      tags: null,
      mpsInstance: 'localhost',
      connectionStatus: false,
      mpsusername: 'admin',
      tenantId: null
    }
    querySpy.mockResolvedValueOnce({ rows: [device], command: '', fields: null, rowCount: 1, oid: 0 })
    const result: Device[] = await deviceTable.getByFriendlyName(device.friendlyName)
    expect(result[0]).toBe(device)
    expect(querySpy).toHaveBeenCalledTimes(1)
  })

  test('should get an empty array when no devices, AND method and default values', async () => {
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 0, oid: 0 })
    const devices: Device[] = await deviceTable.getByTags(['acm', 'ccm'], 'AND')
    expect(devices.length).toBe(0)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
      SELECT 
        guid as "guid",
        hostname as "hostname",
        tags as "tags",
        mpsinstance as "mpsInstance",
        connectionstatus as "connectionStatus",
        mpsusername as "mpsusername",
        tenantid as "tenantId",
        friendlyname as "friendlyName",
        dnssuffix as "dnsSuffix",
        deviceinfo as "deviceInfo",
        ${POWER_STATE_COLUMNS}
      FROM devices 
      WHERE tags @> $1 and tenantId = $4
      ORDER BY guid 
      LIMIT $2 OFFSET $3`,
      [
        ['acm', 'ccm'],
        25,
        0,
        ''
      ]
    )
  })

  test('should get a device when tenantId, skip, top, OR method, device guid matches', async () => {
    const device = {
      guid: '4c4c4544-004b-4210-8033-b6c04f504633',
      hostname: 'hostname',
      tags: ['acm'],
      mpsInstance: 'localhost',
      connectionStatus: false,
      mpsusername: 'admin',
      tenantId: null
    }
    querySpy.mockResolvedValueOnce({ rows: [device], command: '', fields: null, rowCount: 1, oid: 0 })
    const devices: Device[] = await deviceTable.getByTags(['acm', 'ccm'], 'OR', 25, 0, 'tenantId')
    expect(devices.length).toBe(1)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
      SELECT 
        guid as "guid",
        hostname as "hostname",
        tags as "tags",
        mpsinstance as "mpsInstance",
        connectionstatus as "connectionStatus",
        mpsusername as "mpsusername",
        tenantid as "tenantId",
        friendlyname as "friendlyName",
        dnssuffix as "dnsSuffix",
        deviceinfo as "deviceInfo",
        ${POWER_STATE_COLUMNS}
      FROM devices 
      WHERE tags && $1 and tenantId = $4
      ORDER BY guid 
      LIMIT $2 OFFSET $3`,
      [
        ['acm', 'ccm'],
        25,
        0,
        'tenantId'
      ]
    )
  })

  test.each([
    ['get', async () => await deviceTable.get(25, 0, 't1', { field: 'hostname', descending: true })],
    [
      'getByTags AND',
      async () => await deviceTable.getByTags(['acm'], 'AND', 25, 0, 't1', { field: 'hostname', descending: true })
    ],
    [
      'getByTags OR',
      async () => await deviceTable.getByTags(['acm'], 'OR', 25, 0, 't1', { field: 'hostname', descending: true })
    ]
  ])('%s orders by the requested field with a guid tie-break', async (_name, run) => {
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 0, oid: 0 })
    await run()
    const sql = querySpy.mock.calls[0][0] as string
    expect(sql).toContain('ORDER BY LOWER(hostname) DESC, guid \n')
    expect(sql).not.toContain('ORDER BY guid')
  })

  test('should get an array of tag names when tags exist ', async () => {
    querySpy.mockResolvedValueOnce({ rows: ['acm', 'ccm'], command: '', fields: null, rowCount: 1, oid: 0 })
    const tag = await deviceTable.getDistinctTags('4')
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
    SELECT DISTINCT unnest(tags) as tag 
    FROM Devices
    WHERE tenantid = $1`,
      ['4']
    )
    expect(tag.length).toBe(2)
  })

  test('should get an empty array when no tags exist', async () => {
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 0, oid: 0 })
    const tag = await deviceTable.getDistinctTags()
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
    SELECT DISTINCT unnest(tags) as tag 
    FROM Devices
    WHERE tenantid = $1`,
      ['']
    )
    expect(tag.length).toBe(0)
    expect(tag).toEqual([])
  })

  test('should return device when successfully inserted', async () => {
    const getById = vi.spyOn(deviceTable, 'getById')
    const device: Device = {
      guid: '4c4c4544-004b-4210-8033-b6c04f504633',
      hostname: 'hostname',
      tags: null,
      mpsInstance: 'localhost',
      connectionStatus: false,
      mpsusername: 'admin',
      tenantId: null,
      friendlyName: null,
      dnsSuffix: null,
      deviceInfo: {
        fwBuild: '1111',
        fwSku: '16392',
        fwVersion: '16.1',
        currentMode: '0',
        ipAddress: ''
      } as any
    }
    querySpy.mockResolvedValueOnce({ rows: [{ device }], command: '', fields: null, rowCount: 1, oid: 0 })
    getById.mockResolvedValueOnce(device)
    const result = await deviceTable.insert(device)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
      INSERT INTO devices(guid, hostname, tags, mpsinstance, connectionstatus, mpsusername, tenantid, friendlyname, dnssuffix, deviceinfo)
      values($1, $2, ARRAY(SELECT json_array_elements_text($3)), $4, $5, $6, $7, $8, $9, $10)`,
      [
        device.guid,
        device.hostname,
        JSON.stringify(device.tags),
        device.mpsInstance,
        device.connectionStatus,
        device.mpsusername,
        device.tenantId,
        device.friendlyName,
        device.dnsSuffix,
        JSON.stringify(device.deviceInfo)
      ]
    )
    expect(getById).toHaveBeenCalledTimes(1)
    expect(result).toBe(device)
  })

  test('should return device when successfully inserted without deviceInfo field', async () => {
    const getById = vi.spyOn(deviceTable, 'getById')
    const device: Device = {
      guid: '4c4c4544-004b-4210-8033-b6c04f504633',
      hostname: 'hostname',
      tags: null,
      mpsInstance: 'localhost',
      connectionStatus: false,
      mpsusername: 'admin',
      tenantId: null,
      friendlyName: null,
      dnsSuffix: null
    }
    querySpy.mockResolvedValueOnce({ rows: [{ device }], command: '', fields: null, rowCount: 1, oid: 0 })
    getById.mockResolvedValueOnce(device)
    const result = await deviceTable.insert(device)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
      INSERT INTO devices(guid, hostname, tags, mpsinstance, connectionstatus, mpsusername, tenantid, friendlyname, dnssuffix, deviceinfo)
      values($1, $2, ARRAY(SELECT json_array_elements_text($3)), $4, $5, $6, $7, $8, $9, $10)`,
      [
        device.guid,
        device.hostname,
        JSON.stringify(device.tags),
        device.mpsInstance,
        device.connectionStatus,
        device.mpsusername,
        device.tenantId,
        device.friendlyName,
        device.dnsSuffix,
        JSON.stringify(device.deviceInfo)
      ]
    )
    expect(getById).toHaveBeenCalledTimes(1)
    expect(result).toBe(device)
  })

  test('should get null when device not inserted and no exception', async () => {
    const device: Device = {
      guid: '4c4c4544-004b-4210-8033-b6c04f504633',
      hostname: 'hostname',
      tags: null,
      mpsInstance: 'localhost',
      connectionStatus: false,
      mpsusername: 'admin',
      tenantId: null,
      friendlyName: null,
      dnsSuffix: null,
      deviceInfo: {
        fwVersion: '16.1',
        fwBuild: '1111',
        fwSku: '16392',
        currentMode: '0',
        ipAddress: ''
      } as any
    }
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 0, oid: 0 })
    const result = await deviceTable.insert(device)
    expect(result).toBe(null)
  })

  test('should get an exception when device fails to insert', async () => {
    let mpsError = null
    const device: Device = {
      guid: '4c4c4544-004b-4210-8033-b6c04f504633',
      hostname: 'hostname',
      tags: null,
      mpsInstance: 'localhost',
      connectionStatus: false,
      mpsusername: 'admin',
      tenantId: null,
      friendlyName: null,
      dnsSuffix: null,
      deviceInfo: {
        fwVersion: '16.1',
        fwBuild: '1111',
        fwSku: '16392',
        currentMode: '0',
        ipAddress: ''
      } as any
    }
    querySpy.mockRejectedValueOnce(() => {
      throw new Error()
    })
    try {
      await deviceTable.insert(device)
    } catch (error) {
      mpsError = error
    }
    expect(mpsError).toBeInstanceOf(MPSValidationError)
  })

  test('should throw unique key violation exception when a device already exist', async () => {
    let mpsError = null
    const device: Device = {
      guid: '4c4c4544-004b-4210-8033-b6c04f504633',
      hostname: 'hostname',
      tags: null,
      mpsInstance: 'localhost',
      connectionStatus: false,
      mpsusername: 'admin',
      tenantId: null,
      friendlyName: null,
      dnsSuffix: null,
      deviceInfo: {
        fwVersion: '16.1',
        fwBuild: '1111',
        fwSku: '16392',
        currentMode: '0',
        ipAddress: ''
      } as any
    }
    querySpy.mockRejectedValueOnce({ code: '23505' })
    try {
      await deviceTable.insert(device)
    } catch (error) {
      mpsError = error
    }
    expect(mpsError).toBeInstanceOf(MPSValidationError)
  })

  // test('should get a device when device updates with change', async () => {
  //   const getById = vi.spyOn(deviceTable, 'getById')
  //   const device: Device = {
  //     guid: '4c4c4544-004b-4210-8033-b6c04f504633',
  //     hostname: 'hostname',
  //     tags: null,
  //     mpsInstance: 'localhost',
  //     connectionStatus: false,
  //     mpsusername: 'admin',
  //     tenantId: null,
  //     friendlyName: null,
  //     dnsSuffix: null,
  //     deviceInfo: {
  //       fwVersion: '16.1',
  //       fwBuild: '1111',
  //       fwSku: '16392',
  //       currentMode: '0',
  //       ipAddress: ''
  //     } as any
  //   }
  //   querySpy.mockResolvedValueOnce({ rows: [{ device }], command: '', fields: null, rowCount: 1, oid: 0 })
  //   getById.mockResolvedValueOnce(device)
  //   const result = await deviceTable.update(device)
  //   expect(querySpy).toHaveBeenCalledTimes(1)
  //   expect(querySpy).toHaveBeenCalledWith(`
  //     UPDATE devices
  //     SET tags=$2, hostname=$3, mpsinstance=$4, connectionstatus=$5, mpsusername=$6, friendlyname=$8, dnssuffix=$9, deviceinfo=$10
  //     WHERE guid=$1 and tenantid = $7`,
  //   [
  //     device.guid,
  //     device.tags,
  //     device.hostname,
  //     device.mpsInstance,
  //     device.connectionStatus,
  //     device.mpsusername,
  //     device.tenantId,
  //     device.friendlyName,
  //     device.dnsSuffix,
  //     JSON.stringify(device.deviceInfo)
  //   ])
  //   expect(getById).toHaveBeenCalledTimes(1)
  //   expect(result).toBe(device)
  // })

  test('should throw 400 exception when fails to update device', async () => {
    let mpsError = null
    const device: Device = {
      guid: '4c4c4544-004b-4210-8033-b6c04f504633',
      hostname: 'hostname',
      tags: null,
      mpsInstance: 'localhost',
      connectionStatus: false,
      mpsusername: 'admin',
      tenantId: null,
      friendlyName: null,
      dnsSuffix: null,
      deviceInfo: {
        fwVersion: '16.1',
        fwBuild: '1111',
        fwSku: '16392',
        currentMode: '0',
        ipAddress: ''
      } as any
    }
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 0, oid: 0 })
    try {
      await deviceTable.update(device)
    } catch (error) {
      mpsError = error
    }
    expect(mpsError).toBeInstanceOf(MPSValidationError)
  })

  test('should throw an exception when fails to update device', async () => {
    let mpsError = null
    const device: Device = {
      guid: '4c4c4544-004b-4210-8033-b6c04f504633',
      hostname: 'hostname',
      tags: null,
      mpsInstance: 'localhost',
      connectionStatus: false,
      mpsusername: 'admin',
      tenantId: null,
      friendlyName: null,
      dnsSuffix: null,
      deviceInfo: {
        fwVersion: '16.1',
        fwBuild: '1111',
        fwSku: '16392',
        currentMode: '0',
        ipAddress: ''
      } as any
    }
    querySpy.mockRejectedValueOnce(() => {
      throw new Error()
    })
    try {
      await deviceTable.update(device)
    } catch (error) {
      mpsError = error
    }
    expect(mpsError).toBeInstanceOf(MPSValidationError)
  })

  test('should leave the power state columns alone when updating a device', async () => {
    // both writers of this row must keep disjoint SET lists or one clobbers the other
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 1, oid: 0 })
    querySpy.mockResolvedValueOnce({ rows: [{}], command: '', fields: null, rowCount: 1, oid: 0 })
    await deviceTable.update({ guid: '4c4c4544-004b-4210-8033-b6c04f504633', tenantId: '' } as Device)
    const sql = querySpy.mock.calls[0][0]
    expect(sql).toContain('UPDATE devices')
    expect(sql).not.toContain('powerstate')
    expect(sql).not.toContain('ospowersavingstate')
    expect(sql).not.toContain('powerstateupdatedat')
  })

  test('should get true when power state is updated', async () => {
    const updatedAt = new Date('2026-08-25T17:00:00.000Z')
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 1, oid: 0 })
    const result = await deviceTable.updatePowerState(
      '4c4c4544-004b-4210-8033-b6c04f504633',
      4,
      2,
      updatedAt,
      'tenantId'
    )
    expect(result).toBe(true)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
      UPDATE devices 
      SET powerstate=$2, ospowersavingstate=$3, powerstateupdatedat=$4
      WHERE guid=$1 and tenantid = $5
        AND (powerstateupdatedat IS NULL OR powerstateupdatedat <= $4)`,
      [
        '4c4c4544-004b-4210-8033-b6c04f504633',
        4,
        2,
        updatedAt,
        'tenantId'
      ]
    )
  })

  test('should default to an empty tenantId when the power state update omits it', async () => {
    const updatedAt = new Date('2026-08-25T17:00:00.000Z')
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 1, oid: 0 })
    await deviceTable.updatePowerState('4c4c4544-004b-4210-8033-b6c04f504633', 4, 2, updatedAt)
    expect(querySpy).toHaveBeenCalledWith(expect.any(String), [
      '4c4c4544-004b-4210-8033-b6c04f504633',
      4,
      2,
      updatedAt,
      ''
    ])
  })

  test('should get false when no device matches the power state update', async () => {
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 0, oid: 0 })
    const result = await deviceTable.updatePowerState('4c4c4544-004b-4210-8033-b6c04f504633', 4, 2, new Date())
    expect(result).toBe(false)
  })

  test('should return false without retrying when a newer cached reading prevents the update', async () => {
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 0, oid: 0 })
    const updatedAt = new Date('2026-08-25T17:00:00.000Z')

    expect(await deviceTable.updatePowerState('4c4c4544-004b-4210-8033-b6c04f504633', 4, 2, updatedAt)).toBe(false)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      expect.stringContaining('AND (powerstateupdatedat IS NULL OR powerstateupdatedat <= $4)'),
      [
        '4c4c4544-004b-4210-8033-b6c04f504633',
        4,
        2,
        updatedAt,
        ''
      ]
    )
  })

  test('should reject when the power state update fails so the caller can back off', async () => {
    querySpy.mockRejectedValueOnce(new Error('db is down'))
    await expect(
      deviceTable.updatePowerState('4c4c4544-004b-4210-8033-b6c04f504633', 4, 2, new Date())
    ).rejects.toThrow('db is down')
  })

  test('should get true when device connection status update', async () => {
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 1, oid: 0 })
    const result = await deviceTable.clearInstanceStatus('localhost')
    expect(result).toBe(true)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
      UPDATE devices
      SET mpsinstance=$2, connectionstatus=$3
      WHERE mpsinstance=$1`,
      [
        'localhost',
        null,
        false
      ]
    )
  })

  test('should get false when update to connection status fails', async () => {
    querySpy.mockRejectedValueOnce(() => {
      throw new Error()
    })
    const result = await deviceTable.clearInstanceStatus('localhost')
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
      UPDATE devices
      SET mpsinstance=$2, connectionstatus=$3
      WHERE mpsinstance=$1`,
      [
        'localhost',
        null,
        false
      ]
    )
    expect(result).toBe(false)
  })

  test('Should get false when no device deleted', async () => {
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 0, oid: 0 })
    const isDeleted: boolean = await deviceTable.delete('4c4c4544-004b-4210-8033-b6c04f504633')
    expect(isDeleted).toBe(false)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
    DELETE FROM devices 
    WHERE guid = $1 and tenantid = $2`,
      ['4c4c4544-004b-4210-8033-b6c04f504633', '']
    )
  })

  test('Should get true when device deleted', async () => {
    querySpy.mockResolvedValueOnce({ rows: [], command: '', fields: null, rowCount: 1, oid: 0 })
    const isDeleted: boolean = await deviceTable.delete('4c4c4544-004b-4210-8033-b6c04f504633', '4')
    expect(isDeleted).toBe(true)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenCalledWith(
      `
    DELETE FROM devices 
    WHERE guid = $1 and tenantid = $2`,
      ['4c4c4544-004b-4210-8033-b6c04f504633', '4']
    )
  })
})
