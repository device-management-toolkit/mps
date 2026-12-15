/*********************************************************************
 * Copyright (c) Intel Corporation 2026
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

export type DeviceSortField = 'guid' | 'hostname' | 'connectionStatus'

/** Sort order of a device list. Absent means the default order: guid ascending. */
export interface DeviceOrderBy {
  field: DeviceSortField
  descending: boolean
}

// $orderby field names (matched case-insensitively) mapped to the sortable fields.
const fields: Record<string, DeviceSortField> = {
  guid: 'guid',
  hostname: 'hostname',
  connectionstatus: 'connectionStatus'
}

// The SQL expression for each field. Only these strings ever reach a query.
const sqlExpressions: Record<DeviceSortField, string> = {
  guid: 'guid',
  hostname: 'LOWER(hostname)',
  connectionStatus: 'connectionstatus'
}

/**
 * Parses an OData $orderby value for the device list: one field, optionally followed by
 * asc or desc ("hostname desc"). Returns undefined for an absent or empty value and null
 * when the value is not valid (including a repeated parameter, which arrives as an array).
 */
export function parseDeviceOrderBy(value?: unknown): DeviceOrderBy | null | undefined {
  if (value == null) {
    return undefined
  }
  if (typeof value !== 'string') {
    return null
  }
  const parts = value
    .trim()
    .split(/\s+/)
    .filter((p) => p !== '')
  if (parts.length === 0) {
    return undefined
  }
  if (parts.length > 2) {
    return null
  }
  // Own properties only, so names such as "constructor" are not taken from the prototype.
  const name = parts[0].toLowerCase()
  if (!Object.hasOwn(fields, name)) {
    return null
  }
  const field = fields[name]
  const direction = (parts[1] ?? 'asc').toLowerCase()
  if (direction !== 'asc' && direction !== 'desc') {
    return null
  }
  return { field, descending: direction === 'desc' }
}

// The sort field, falling back to guid for anything outside the allowlist.
function sortField(orderBy?: DeviceOrderBy): DeviceSortField {
  return orderBy != null && Object.hasOwn(sqlExpressions, orderBy.field) ? orderBy.field : 'guid'
}

/** ORDER BY terms for Postgres. Host names sort case-insensitively; guid breaks ties. */
export function deviceOrderBySql(orderBy?: DeviceOrderBy): string {
  const field = sortField(orderBy)
  const expression = `${sqlExpressions[field]}${orderBy?.descending === true ? ' DESC' : ''}`
  return field === 'guid' ? expression : `${expression}, guid`
}

/** Mongo sort document; guid breaks ties. */
export function deviceOrderByMongoSort(orderBy?: DeviceOrderBy): Record<string, 1 | -1> {
  const field = sortField(orderBy)
  const sort: Record<string, 1 | -1> = { [field]: orderBy?.descending === true ? -1 : 1 }
  if (field !== 'guid') {
    sort.guid = 1
  }
  return sort
}

// Temporary field holding the lowercased host name while a Mongo list is sorted.
const hostnameSortKey = 'hostnameSortKey'

/**
 * Mongo aggregation that orders matching devices by host name ignoring case, matching
 * LOWER(hostname) in Postgres, with guid breaking ties. A collation is never used: it would
 * also make the tenantId match case-insensitive. A limit of 0 or less means no limit.
 */
export function deviceHostnameSortPipeline(
  query: Record<string, unknown>,
  descending: boolean,
  limit: number,
  offset: number
): Record<string, unknown>[] {
  const pipeline: Record<string, unknown>[] = [
    { $match: query },
    { $addFields: { [hostnameSortKey]: { $toLower: '$hostname' } } },
    { $sort: { [hostnameSortKey]: descending ? -1 : 1, guid: 1 } },
    { $skip: offset }
  ]
  if (limit > 0) {
    pipeline.push({ $limit: limit })
  }
  pipeline.push({ $project: { [hostnameSortKey]: 0 } })
  return pipeline
}
