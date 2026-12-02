/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

export default (req, res, next): any => {
  // Add custom middleware logic here
  // Example use-cases would be handling custom authentication tokens, adding trace IDs, debugging requests, etc...

  // You can access the Database interface by using req.db
  // You can access the secret provide instance by using req.secrets

  // For example setting properties on the secret provider and database implementations:
  // req.secrets.myToken = req.headers['x-header-token']
  // req.db.customProperty = req.headers['x-db-info']

  // For setting the tenantId use req.tenantId
  // req.tenantId = req.headers['x-tenant-id-token'] // pull tenant id from header
  req.tenantId = '' // default blank tenant
  // Be sure to reject requests that do not have access to the tenant
  //   if (req.tenantId === <resource's>.tenantId) {
  //     next()
  //   } else {
  //     res.send(401).end()
  //   }

  // To prefix every log line for this request with a trace ID (and tenant), wrap next() in a log context.
  // Validate caller-supplied IDs, since they are written into log lines:
  // At the top of the file: import { randomUUID } from 'node:crypto'
  //                         import { logContext } from '../../logging/index.js'
  // const header = req.headers['x-request-id']
  // const traceId = typeof header === 'string' && /^[\w.:-]{1,128}$/.test(header) ? header : randomUUID()
  // logContext.run({ traceId, tenantId: req.tenantId }, next)
  // return

  // ensure next is called when appropriate, or return an error code using res
  next()
}
