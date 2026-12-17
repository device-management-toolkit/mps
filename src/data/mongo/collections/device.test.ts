/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { vi, type Mocked } from 'vitest'
import { type Db, type Collection } from 'mongodb'
import { MongoDeviceTable } from './device.js'
vi.mock('mongodb')

describe('MongoDeviceTable', () => {
  let db: Mocked<Db>
  let collection: Mocked<Collection>
  let mongoDeviceTable: MongoDeviceTable

  beforeEach(() => {
    collection = {
      countDocuments: vi.fn(),
      find: vi.fn(),
      aggregate: vi.fn(),
      findOne: vi.fn(),
      deleteOne: vi.fn(),
      insertOne: vi.fn(),
      findOneAndUpdate: vi.fn(),
      distinct: vi.fn(),
      updateOne: vi.fn(),
      updateMany: vi.fn()
    } as any

    db = {
      collection: vi.fn().mockReturnValue(collection)
    } as any

    mongoDeviceTable = new MongoDeviceTable(db)
  })

  it('should return count of documents matching tenantId', async () => {
    collection.countDocuments.mockResolvedValue(10)

    const result = await mongoDeviceTable.getCount('someTenantId')

    expect(result).toBe(10)
    expect(collection.countDocuments).toHaveBeenCalledWith({ tenantId: 'someTenantId' })
  })

  it('should fetch documents based on limit, offset and tenantId', async () => {
    const mockData = [{ some: 'data' }]
    collection.find.mockReturnValue({
      skip: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      toArray: vi.fn<any>().mockResolvedValue(mockData)
    } as any)

    const result = await mongoDeviceTable.get('5', '10', 'someTenantId')

    expect(result).toEqual(mockData)
    // No $orderby keeps the unsorted find used before sorting existed.
    expect(collection.find).toHaveBeenCalledWith({ tenantId: 'someTenantId' })
  })

  it('should sort documents by hostname through an aggregation, never a collation', async () => {
    const mockData = [{ guid: 'g1' }]
    collection.aggregate.mockReturnValue({ toArray: vi.fn<any>().mockResolvedValue(mockData) } as any)

    const result = await mongoDeviceTable.get('5', '10', 'someTenantId', { field: 'hostname', descending: true })

    expect(result).toEqual(mockData)
    expect(collection.find).not.toHaveBeenCalled()
    expect(collection.aggregate).toHaveBeenCalledWith([
      { $match: { tenantId: 'someTenantId' } },
      { $addFields: { hostnameSortKey: { $toLower: '$hostname' } } },
      { $sort: { hostnameSortKey: -1, guid: 1 } },
      { $skip: 10 },
      { $limit: 5 },
      { $project: { hostnameSortKey: 0 } }
    ])
  })

  it('should sort documents fetched by tags by hostname through an aggregation', async () => {
    collection.aggregate.mockReturnValue({ toArray: vi.fn<any>().mockResolvedValue([]) } as any)

    await mongoDeviceTable.getByTags(['tag1'], 'AND', '5', '0', 'someTenantId', {
      field: 'hostname',
      descending: false
    })

    expect(collection.aggregate).toHaveBeenCalledWith(
      expect.arrayContaining([{ $match: { tags: { $all: ['tag1'] }, tenantId: 'someTenantId' } }])
    )
  })

  it('should sort by guid when asked', async () => {
    collection.find.mockReturnValue({
      skip: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      toArray: vi.fn<any>().mockResolvedValue([])
    } as any)

    await mongoDeviceTable.get('5', '10', 'someTenantId', { field: 'guid', descending: true })

    expect(collection.find).toHaveBeenCalledWith({ tenantId: 'someTenantId' }, { sort: { guid: -1 } })
  })

  it('should sort documents fetched by tags', async () => {
    collection.find.mockReturnValue({
      skip: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      toArray: vi.fn<any>().mockResolvedValue([])
    } as any)

    await mongoDeviceTable.getByTags(['tag1'], 'OR', '5', '10', 'someTenantId', {
      field: 'connectionStatus',
      descending: false
    })

    expect(collection.find).toHaveBeenCalledWith(
      { tags: { $in: ['tag1'] }, tenantId: 'someTenantId' },
      { sort: { connectionStatus: 1, guid: 1 } }
    )
  })

  it('should fetch document by id and tenantId', async () => {
    const mockData = { guid: 'someId', some: 'data' }
    collection.findOne.mockResolvedValue(mockData)

    const result = await mongoDeviceTable.getById('someId', 'someTenantId')

    expect(result).toEqual(mockData)
    expect(collection.findOne).toHaveBeenCalledWith({ guid: 'someId', tenantId: 'someTenantId' })
  })

  it('should delete document by guid and tenantId', async () => {
    collection.deleteOne.mockResolvedValue({ deletedCount: 1 } as any)

    const result = await mongoDeviceTable.delete('someGuid', 'someTenantId')

    expect(result).toBe(true)
    expect(collection.deleteOne).toHaveBeenCalledWith({ guid: 'someGuid', tenantId: 'someTenantId' })
  })

  it('should insert a device', async () => {
    const mockDevice = { some: 'device' } as any
    collection.insertOne.mockResolvedValue({ acknowledged: true } as any)

    const result = await mongoDeviceTable.insert(mockDevice)

    const stored = { some: 'device', powerState: null, osPowerSavingState: null, powerStateUpdatedAt: null }
    expect(result).toEqual(stored)
    expect(collection.insertOne).toHaveBeenCalledWith(stored)
  })

  it('should not insert power state fields supplied by the caller', async () => {
    const device = {
      guid: 'someGuid',
      powerState: 4,
      osPowerSavingState: 2,
      powerStateUpdatedAt: new Date('2026-08-25T17:00:00.000Z')
    } as any
    collection.insertOne.mockResolvedValue({ acknowledged: true } as any)

    const result = await mongoDeviceTable.insert(device)

    const stored = { guid: 'someGuid', powerState: null, osPowerSavingState: null, powerStateUpdatedAt: null }
    expect(collection.insertOne).toHaveBeenCalledWith(stored)
    expect(result).toEqual(stored)
  })

  it('should throw error when insertion is not acknowledged', async () => {
    const mockDevice = { some: 'device' } as any
    collection.insertOne.mockResolvedValue({ acknowledged: false } as any)

    await expect(mongoDeviceTable.insert(mockDevice)).rejects.toThrow('Failed to insert')
  })

  it('should update a device', async () => {
    const mockDevice = { _id: 1, tenantId: 'someTenantId', some: 'device' } as any
    collection.findOneAndUpdate.mockResolvedValue(mockDevice)

    const result = await mongoDeviceTable.update(mockDevice)

    expect(result).toEqual(mockDevice)
    expect(collection.findOneAndUpdate).toHaveBeenCalled()
  })

  it('should not write the power state fields from the generic update', async () => {
    const device = {
      guid: 'someGuid',
      tenantId: 'someTenantId',
      hostname: 'host',
      powerState: 4,
      osPowerSavingState: 2,
      powerStateUpdatedAt: new Date('2026-08-25T17:00:00.000Z')
    } as any
    collection.findOneAndUpdate.mockResolvedValue(device)

    await mongoDeviceTable.update(device)

    expect(collection.findOneAndUpdate).toHaveBeenCalledWith(
      { guid: 'someGuid', tenantId: 'someTenantId' },
      { $set: { guid: 'someGuid', tenantId: 'someTenantId', hostname: 'host' } },
      { returnDocument: 'after', includeResultMetadata: false }
    )
  })

  it('should return count of connected devices', async () => {
    collection.countDocuments.mockResolvedValue(5)

    const result = await mongoDeviceTable.getConnectedDevices('someTenantId')

    expect(result).toBe(5)
    expect(collection.countDocuments).toHaveBeenCalledWith({ connectionStatus: true, tenantId: 'someTenantId' })
  })

  it('should return distinct tags', async () => {
    const mockTags = ['tag1', 'tag2']
    collection.distinct.mockResolvedValue(mockTags)

    const result = await mongoDeviceTable.getDistinctTags('someTenantId')

    expect(result).toEqual(mockTags)
    expect(collection.distinct).toHaveBeenCalledWith('tags', { tenantId: 'someTenantId' })
  })

  it('should fetch documents based on tags and method AND', async () => {
    const mockData = [{ some: 'data' }]
    const mockTags = ['tag1', 'tag2']
    collection.find.mockReturnValue({
      skip: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      toArray: vi.fn<any>().mockResolvedValue(mockData)
    } as any)

    const result = await mongoDeviceTable.getByTags(mockTags, 'AND', '5', '10', 'someTenantId')

    expect(result).toEqual(mockData)
    expect(collection.find).toHaveBeenCalledWith({ tags: { $all: mockTags }, tenantId: 'someTenantId' })
  })

  it('should fetch documents by friendly name', async () => {
    const mockData = [{ friendlyName: 'someName' }]
    collection.find.mockReturnValue({
      toArray: vi.fn<any>().mockResolvedValue(mockData)
    } as any)

    const result = await mongoDeviceTable.getByFriendlyName('someName', 'someTenantId')

    expect(result).toEqual(mockData)
  })

  it('should fetch documents by hostname', async () => {
    const mockData = [{ hostname: 'someHostname' }]
    collection.find.mockReturnValue({
      toArray: vi.fn<any>().mockResolvedValue(mockData)
    } as any)

    const result = await mongoDeviceTable.getByHostname('someHostname', 'someTenantId')

    expect(result).toEqual(mockData)
  })

  it('should update the power state for a device', async () => {
    const updatedAt = new Date('2026-08-25T17:00:00.000Z')
    collection.updateOne.mockResolvedValue({ matchedCount: 1 } as any)

    const result = await mongoDeviceTable.updatePowerState('someGuid', 4, 2, updatedAt, 'someTenantId')

    expect(result).toBe(true)
    expect(collection.updateOne).toHaveBeenCalledWith(
      {
        guid: 'someGuid',
        tenantId: 'someTenantId',
        $or: [{ powerStateUpdatedAt: null }, { powerStateUpdatedAt: { $lte: updatedAt } }]
      },
      { $set: { powerState: 4, osPowerSavingState: 2, powerStateUpdatedAt: updatedAt } }
    )
  })

  it('should default to an empty tenantId when the power state update omits it', async () => {
    const updatedAt = new Date('2026-08-25T17:00:00.000Z')
    collection.updateOne.mockResolvedValue({ matchedCount: 1 } as any)

    await mongoDeviceTable.updatePowerState('someGuid', 4, 2, updatedAt)

    expect(collection.updateOne).toHaveBeenCalledWith(
      {
        guid: 'someGuid',
        tenantId: '',
        $or: [{ powerStateUpdatedAt: null }, { powerStateUpdatedAt: { $lte: updatedAt } }]
      },
      { $set: { powerState: 4, osPowerSavingState: 2, powerStateUpdatedAt: updatedAt } }
    )
  })

  it('should return false when no device matches the power state update', async () => {
    collection.updateOne.mockResolvedValue({ matchedCount: 0 } as any)

    const result = await mongoDeviceTable.updatePowerState('someGuid', 4, 2, new Date(), 'someTenantId')

    expect(result).toBe(false)
  })

  it('should return false without retrying when a newer cached reading prevents the update', async () => {
    collection.updateOne.mockResolvedValue({ matchedCount: 0, modifiedCount: 0 } as any)
    const updatedAt = new Date('2026-08-25T17:00:00.000Z')

    expect(await mongoDeviceTable.updatePowerState('someGuid', 4, 2, updatedAt, 'someTenantId')).toBe(false)
    expect(collection.updateOne).toHaveBeenCalledTimes(1)
    expect(collection.updateOne).toHaveBeenCalledWith(
      {
        guid: 'someGuid',
        tenantId: 'someTenantId',
        $or: [{ powerStateUpdatedAt: null }, { powerStateUpdatedAt: { $lte: updatedAt } }]
      },
      { $set: { powerState: 4, osPowerSavingState: 2, powerStateUpdatedAt: updatedAt } }
    )
  })

  it('should return true for an unchanged reading with an equal timestamp', async () => {
    collection.updateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 0 } as any)

    expect(await mongoDeviceTable.updatePowerState('someGuid', 4, 2, new Date(), 'someTenantId')).toBe(true)
  })

  it('should reject when the power state update fails so the caller can back off', async () => {
    collection.updateOne.mockRejectedValue(new Error('mongo is down'))

    await expect(mongoDeviceTable.updatePowerState('someGuid', 4, 2, new Date(), 'someTenantId')).rejects.toThrow(
      'mongo is down'
    )
  })

  it('should clear instance status', async () => {
    collection.updateMany.mockResolvedValue({ modifiedCount: 5 } as any)

    const result = await mongoDeviceTable.clearInstanceStatus('someMpsInstance')

    expect(result).toBe(true)
    expect(collection.updateMany).toHaveBeenCalledWith(
      { mpsInstance: 'someMpsInstance' },
      { $set: { mpsInstance: null, connectionStatus: false } }
    )
  })
})
