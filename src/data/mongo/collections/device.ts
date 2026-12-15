/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { type Db, type Collection, type WithId, type OptionalId } from 'mongodb'
import { type Device } from '../../../models/models.js'
import { type IDeviceTable } from '../../../interfaces/IDeviceTable.js'
import { DefaultSkip, DefaultTop } from '../../../utils/constants.js'
import { type DeviceOrderBy, deviceHostnameSortPipeline, deviceOrderByMongoSort } from '../../../utils/deviceOrderBy.js'

export class MongoDeviceTable implements IDeviceTable {
  private readonly db: Db
  private readonly collectionName: string = 'devices'

  constructor(db: Db) {
    this.db = db
  }

  private get collection(): Collection<Document> {
    return this.db.collection(this.collectionName)
  }

  async getCount(tenantId = ''): Promise<number> {
    const count = await this.collection.countDocuments({ tenantId })
    return count
  }

  async get(
    limit: string = DefaultTop.toString(),
    offset: string = DefaultSkip.toString(),
    tenantId = '',
    orderBy?: DeviceOrderBy
  ): Promise<Device[]> {
    return await this.list({ tenantId }, limit, offset, orderBy)
  }

  async getById(id: string, tenantId = ''): Promise<Device> {
    return this.collection.findOne({ guid: id, tenantId }) as unknown as WithId<Device>
  }

  async delete(id: string, tenantId = ''): Promise<boolean> {
    const result = await this.collection.deleteOne({ guid: id, tenantId })
    return result.deletedCount && result.deletedCount > 0
  }

  async insert(item: Device): Promise<Device> {
    // power state is server-owned; a new device has no reading yet
    const device: Device = { ...item, powerState: null, osPowerSavingState: null, powerStateUpdatedAt: null }
    const result = await this.collection.insertOne(device as OptionalId<any>)
    if (!result.acknowledged) {
      throw new Error('Failed to insert')
    }
    return device
  }

  async update(item: Device): Promise<WithId<Device>> {
    // power state is server-owned; only updatePowerState writes it
    const { powerState, osPowerSavingState, powerStateUpdatedAt, ...updatable } = item
    const result = await this.collection.findOneAndUpdate(
      { guid: item.guid, tenantId: item.tenantId },
      { $set: updatable },
      { returnDocument: 'after', includeResultMetadata: false }
    )
    return result as any
  }

  async getConnectedDevices(tenantId = ''): Promise<number> {
    const count = await this.collection.countDocuments({ connectionStatus: true, tenantId })
    return count
  }

  async getDistinctTags(tenantId = ''): Promise<string[]> {
    const tags = await this.collection.distinct('tags', { tenantId })
    return tags
  }

  async getByTags(
    tags: string[],
    method: string,
    top: string = DefaultTop.toString(),
    skip: string = DefaultSkip.toString(),
    tenantId = '',
    orderBy?: DeviceOrderBy
  ): Promise<WithId<Device>[]> {
    const query = method === 'AND' ? { tags: { $all: tags }, tenantId } : { tags: { $in: tags }, tenantId }
    return await this.list(query, top, skip, orderBy)
  }

  // One page of devices in the requested order. Host name order runs as an aggregation on a
  // lowercased copy of the field; every other order is a plain find. Without an order the find
  // stays unsorted, as before $orderby existed, so it adds no unindexed sort.
  private async list(
    query: Record<string, unknown>,
    limit: string,
    offset: string,
    orderBy?: DeviceOrderBy
  ): Promise<WithId<Device>[]> {
    if (orderBy?.field === 'hostname') {
      return (await this.collection
        .aggregate(deviceHostnameSortPipeline(query, orderBy.descending, parseInt(limit, 10), parseInt(offset, 10)))
        .toArray()) as unknown as WithId<Device>[]
    }
    const cursor =
      orderBy == null
        ? this.collection.find(query)
        : this.collection.find(query, { sort: deviceOrderByMongoSort(orderBy) })
    return cursor.skip(parseInt(offset, 10)).limit(parseInt(limit, 10)).toArray() as unknown as WithId<Device>[]
  }

  async getByFriendlyName(friendlyName: string, tenantId = ''): Promise<Device[]> {
    return this.collection.find({ friendlyName, tenantId }).toArray() as unknown as WithId<Device>[]
  }

  async getByHostname(hostname: string, tenantId = ''): Promise<Device[]> {
    return this.collection.find({ hostname, tenantId }).toArray() as unknown as WithId<Device>[]
  }

  async updatePowerState(
    guid: string,
    powerState: number,
    osPowerSavingState: number,
    updatedAt: Date,
    tenantId = ''
  ): Promise<boolean> {
    const result = await this.collection.updateOne(
      {
        guid,
        tenantId,
        $or: [{ powerStateUpdatedAt: null }, { powerStateUpdatedAt: { $lte: updatedAt } }]
      },
      { $set: { powerState, osPowerSavingState, powerStateUpdatedAt: updatedAt } }
    )
    // null matches missing timestamps too; newer readings are never overwritten
    // matchedCount, not modifiedCount: re-writing an unchanged power state is a successful no-op
    return result.matchedCount > 0
  }

  async clearInstanceStatus(mpsInstance: string): Promise<boolean> {
    const result = await this.collection.updateMany(
      { mpsInstance },
      { $set: { mpsInstance: null, connectionStatus: false } }
    )
    return result.modifiedCount && result.modifiedCount > 0
  }
}
