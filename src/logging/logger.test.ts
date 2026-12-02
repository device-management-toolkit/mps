/*********************************************************************
 * Copyright (c) Intel Corporation 2026
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { Writable } from 'node:stream'
import { type Logger, transports } from 'winston'
import { logger } from './logger.js'
import { logContext } from './logContext.js'

// triple-beam's MESSAGE key, where winston puts the formatted line.
const MESSAGE = Symbol.for('message')
const winstonLogger = logger as unknown as Logger

const capture = (lines: string[]): InstanceType<typeof transports.Stream> =>
  new transports.Stream({
    stream: new Writable({
      objectMode: true,
      write(info, _encoding, callback) {
        lines.push(info[MESSAGE])
        callback()
      }
    })
  })

describe('logger context', () => {
  let lines: string[]
  let transport: InstanceType<typeof transports.Stream>
  beforeEach(() => {
    lines = []
    transport = capture(lines)
    winstonLogger.add(transport)
  })
  afterEach(() => {
    winstonLogger.remove(transport)
  })

  it('omits the prefix outside a context or for an empty one', () => {
    logger.info('plain')
    logContext.run({}, () => {
      logger.info('empty')
    })
    expect(lines[0]).toMatch(/ info: plain$/)
    expect(lines[1]).toMatch(/ info: empty$/)
  })

  it('formats context fields as a bracketed prefix', () => {
    logContext.run({ traceId: 'abc', tenant: 't1' }, () => {
      logger.info('both')
    })
    expect(lines[0]).toMatch(/ info: \[traceId=abc tenant=t1\] both$/)
  })

  it('adds the active context to every log call shape', async () => {
    await logContext.run({ traceId: 'abc' }, async () => {
      logger.info('one arg')
      await Promise.resolve()
      logger.warn('two %s', 'args')
      logger.error(new Error('boom'))
    })
    expect(lines).toHaveLength(3)
    for (const line of lines) {
      expect(line).toContain('[traceId=abc] ')
    }
  })

  it('does not overwrite fields on a logged object', () => {
    const err = Object.assign(new Error('boom'), { context: 'mine' })
    logContext.run({ traceId: 'abc' }, () => {
      logger.error(err)
    })
    expect(err.context).toBe('mine')
  })
})
