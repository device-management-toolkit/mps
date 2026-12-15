/*********************************************************************
 * Copyright (c) Intel Corporation 2026
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import {
  deviceHostnameSortPipeline,
  deviceOrderByMongoSort,
  deviceOrderBySql,
  parseDeviceOrderBy
} from './deviceOrderBy.js'

describe('parseDeviceOrderBy', () => {
  it.each([
    [undefined, undefined],
    ['', undefined],
    ['   ', undefined],
    ['hostname', { field: 'hostname', descending: false }],
    ['hostname asc', { field: 'hostname', descending: false }],
    ['hostName DESC', { field: 'hostname', descending: true }],
    ['guid desc', { field: 'guid', descending: true }],
    ['connectionStatus', { field: 'connectionStatus', descending: false }],
    ['connectionstatus desc', { field: 'connectionStatus', descending: true }]
  ])('parses %j', (value, expected) => {
    expect(parseDeviceOrderBy(value)).toEqual(expected)
  })

  it.each([
    'password',
    'tags',
    'hostname sideways',
    'hostname desc guid',
    'hostname,guid',
    'hostname; DROP TABLE devices',
    'constructor',
    '__proto__',
    'toString desc',
    ['hostname', 'guid'],
    { field: 'hostname' }
  ])('rejects %j', (value) => {
    expect(parseDeviceOrderBy(value)).toBeNull()
  })
})

describe('deviceOrderBySql', () => {
  it.each([
    [undefined, 'guid'],
    [{ field: 'guid', descending: true }, 'guid DESC'],
    [{ field: 'hostname', descending: false }, 'LOWER(hostname), guid'],
    [{ field: 'hostname', descending: true }, 'LOWER(hostname) DESC, guid'],
    [{ field: 'connectionStatus', descending: true }, 'connectionstatus DESC, guid']
  ])('builds %j', (orderBy: any, expected) => {
    expect(deviceOrderBySql(orderBy)).toBe(expected)
  })

  it('falls back to guid for a field outside the allowlist', () => {
    expect(deviceOrderBySql({ field: 'password; --' as any, descending: true })).toBe('guid DESC')
    expect(deviceOrderByMongoSort({ field: 'password' as any, descending: false })).toStrictEqual({ guid: 1 })
  })
})

describe('deviceOrderByMongoSort', () => {
  it.each([
    [undefined, { guid: 1 }],
    [{ field: 'guid', descending: true }, { guid: -1 }],
    [
      { field: 'hostname', descending: true },
      { hostname: -1, guid: 1 }
    ],
    [
      { field: 'connectionStatus', descending: false },
      { connectionStatus: 1, guid: 1 }
    ]
  ])('builds %j', (orderBy: any, expected) => {
    expect(deviceOrderByMongoSort(orderBy)).toStrictEqual(expected)
    expect(Object.keys(deviceOrderByMongoSort(orderBy))).toEqual(Object.keys(expected))
  })
})

describe('deviceHostnameSortPipeline', () => {
  it('matches the query as given, then sorts on a lowercased host name with a guid tie-break', () => {
    expect(deviceHostnameSortPipeline({ tenantId: 'TenantA' }, true, 10, 20)).toEqual([
      { $match: { tenantId: 'TenantA' } },
      { $addFields: { hostnameSortKey: { $toLower: '$hostname' } } },
      { $sort: { hostnameSortKey: -1, guid: 1 } },
      { $skip: 20 },
      { $limit: 10 },
      { $project: { hostnameSortKey: 0 } }
    ])
  })

  it('leaves out $limit when there is no limit', () => {
    expect(deviceHostnameSortPipeline({ tenantId: '' }, false, 0, 0)).toEqual([
      { $match: { tenantId: '' } },
      { $addFields: { hostnameSortKey: { $toLower: '$hostname' } } },
      { $sort: { hostnameSortKey: 1, guid: 1 } },
      { $skip: 0 },
      { $project: { hostnameSortKey: 0 } }
    ])
  })
})
