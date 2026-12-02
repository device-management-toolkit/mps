/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import * as winston from 'winston'
import { type ILogger } from '../interfaces/ILogger.js'
import { logContext, type LogContext } from './logContext.js'

const { combine, timestamp, printf } = winston.format

// Symbol key so the context never overwrites a field on a logged object; JSON formats skip it.
const LOG_CONTEXT = Symbol('logContext')

const formatContext = (context: LogContext | undefined): string => {
  const pairs = Object.entries(context ?? {}).map(([key, value]) => `${key}=${value}`)
  return pairs.length > 0 ? `[${pairs.join(' ')}] ` : ''
}

const myFormat = printf(
  (info) =>
    `${info.timestamp as string} ${info.level}: ${formatContext(info[LOG_CONTEXT] as LogContext | undefined)}${info.message}`
)

export const logger: ILogger = winston.createLogger({
  level: process.env.MPS_LOG_LEVEL ?? 'info',
  format: combine(timestamp(), myFormat),
  // winston merges defaultMeta at call time, so this getter reads the caller's async context.
  defaultMeta: {
    get [LOG_CONTEXT]() {
      return logContext.getStore()
    }
  },
  transports: [
    new winston.transports.Console()
  ],
  exceptionHandlers: [
    new winston.transports.Console()
  ],
  exitOnError: false
})
