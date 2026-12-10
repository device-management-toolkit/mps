/*********************************************************************
 * Copyright (c) Intel Corporation 2026
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { describe, expect, it } from 'vitest'
import { validationResult } from 'express-validator'
import { powerActionValidator } from './powerActionValidator.js'

async function getValidationErrors(body: any): Promise<any[]> {
  const req: any = { body, query: {}, params: {} }
  for (const chain of powerActionValidator()) {
    await chain.run(req)
  }
  return validationResult(req).array()
}

describe('powerAction validator', () => {
  it.each([
    2,
    3,
    4,
    5,
    6,
    7,
    8,
    10,
    11,
    12,
    13,
    14,
    15,
    16,
    17,
    500,
    501
  ])('accepts action %i', async (action) => {
    const errors = await getValidationErrors({ action })
    expect(errors).toHaveLength(0)
  })

  it.each([
    100,
    101,
    104,
    105,
    106,
    107,
    108,
    109,
    110,
    200,
    201,
    202,
    203,
    300,
    301,
    400,
    401
  ])('rejects boot option action %i (sent to power/bootOptions instead)', async (action) => {
    const errors = await getValidationErrors({ action })
    expect(errors.some((e) => e.path === 'action')).toBe(true)
  })

  it.each([
    0,
    1,
    9,
    18,
    'abc'
  ])('rejects action %s', async (action) => {
    const errors = await getValidationErrors({ action })
    expect(errors.some((e) => e.path === 'action')).toBe(true)
  })

  it('rejects a missing action', async () => {
    const errors = await getValidationErrors({})
    expect(errors.some((e) => e.path === 'action')).toBe(true)
  })
})
