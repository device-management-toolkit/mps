/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { type Device } from '../models/models.js'
import { type ITable } from './ITable.js'
import { type DeviceOrderBy } from '../utils/deviceOrderBy.js'

export interface IDeviceTable extends ITable<Device> {
  get: (
    limit: number | string,
    offset: number | string,
    tenantId?: string,
    orderBy?: DeviceOrderBy
  ) => Promise<Device[]>
  getConnectedDevices: (tenantId?: string) => Promise<number>
  getDistinctTags: (tenantId?: string) => Promise<string[]>
  getByTags: (
    tags: string[],
    method: string,
    limit: number | string,
    offset: number | string,
    tenantId?: string,
    orderBy?: DeviceOrderBy
  ) => Promise<Device[]>
  getByFriendlyName: (hostname: string, tenantId?: string) => Promise<Device[]>
  getByHostname: (hostname: string, tenantId?: string) => Promise<Device[]>
  updatePowerState: (
    guid: string,
    powerState: number,
    osPowerSavingState: number,
    updatedAt: Date,
    tenantId?: string
  ) => Promise<boolean>
  clearInstanceStatus: (mpsInstance: string) => Promise<boolean>
}
