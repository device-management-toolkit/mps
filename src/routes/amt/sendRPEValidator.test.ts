/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { describe, expect, it } from 'vitest'
import { validationResult } from 'express-validator'
import { sendRPEValidator } from './sendRPEValidator.js'
import { MAX_RPE_CREDENTIAL_BYTES } from './rpeConstants.js'

async function getValidationErrors(body: any): Promise<any[]> {
  const req: any = { body, query: {}, params: {} }
  const chains = sendRPEValidator()
  for (const chain of chains) {
    await chain.run(req)
  }
  return validationResult(req).array()
}

describe('sendRPE validator', () => {
  describe.each(['ssdPassword', 'psid'])('%s byte limits', (field) => {
    it('does not expose oversized credentials in validation errors', async () => {
      const credential = 'secret-credential'.repeat(5)
      const errors = await getValidationErrors({ secureEraseAllSSDs: true, [field]: credential })

      expect(errors.some((error) => error.path === field)).toBe(true)
      expect(JSON.stringify(errors)).not.toContain(credential)
    })

    it.each([
      '',
      'p'.repeat(33),
      'p'.repeat(MAX_RPE_CREDENTIAL_BYTES),
      '\u00e9'.repeat(32),
      '\u00e9'.repeat(16) + 'p'.repeat(32)
    ])('accepts credentials up to 64 UTF-8 bytes (%s)', async (value) => {
      expect(await getValidationErrors({ secureEraseAllSSDs: true, [field]: value })).toHaveLength(0)
    })

    it.each([
      123,
      {},
      'p'.repeat(MAX_RPE_CREDENTIAL_BYTES + 1),
      '\u00e9'.repeat(33),
      '\u00e9'.repeat(32) + 'p',
      '\u20ac'.repeat(22)
    ])('rejects invalid or oversized credentials (%s)', async (value) => {
      const errors = await getValidationErrors({ secureEraseAllSSDs: true, [field]: value })
      expect(errors.some((error) => error.path === field)).toBe(true)
      if (typeof value === 'string') {
        expect(errors.some((error) => error.msg.includes(`${MAX_RPE_CREDENTIAL_BYTES} bytes`))).toBe(true)
      }
    })
  })

  describe.each(['ssdPassword', 'psid'])('%s without SSD erase', (field) => {
    it.each([
      { tpmClear: true },
      { tpmClear: true, secureEraseAllSSDs: false },
      { unconfigureCSME: true },
      { unconfigureCSME: true, secureEraseAllSSDs: false }
    ])('accepts ignored credentials without SSD erase: %o', async (options) => {
      for (const credential of ['secret-credential', 'p'.repeat(MAX_RPE_CREDENTIAL_BYTES + 1)]) {
        expect(await getValidationErrors({ ...options, [field]: credential })).toHaveLength(0)
      }
    })

    it.each([
      { tpmClear: true },
      { tpmClear: true, secureEraseAllSSDs: false },
      { unconfigureCSME: true },
      { unconfigureCSME: true, secureEraseAllSSDs: false }
    ])('accepts an empty credential without SSD erase: %o', async (options) => {
      expect(await getValidationErrors({ ...options, [field]: '' })).toHaveLength(0)
    })
  })

  describe('valid requests', () => {
    it('treats null options and credentials as unset', async () => {
      expect(
        await getValidationErrors({
          secureEraseAllSSDs: true,
          tpmClear: null,
          restoreBIOSToEOM: null,
          unconfigureCSME: null,
          ssdPassword: null,
          psid: null
        })
      ).toHaveLength(0)
      expect(await getValidationErrors({ secureEraseAllSSDs: null, tpmClear: true })).toHaveLength(0)
    })

    it('accepts a single boolean erase option', async () => {
      const errors = await getValidationErrors({ secureEraseAllSSDs: true })
      expect(errors).toHaveLength(0)
    })

    it('accepts multiple erase options', async () => {
      const errors = await getValidationErrors({
        secureEraseAllSSDs: true,
        tpmClear: true,
        restoreBIOSToEOM: false,
        unconfigureCSME: false
      })
      expect(errors).toHaveLength(0)
    })

    it('accepts CSME-only erase', async () => {
      const errors = await getValidationErrors({ unconfigureCSME: true })
      expect(errors).toHaveLength(0)
    })

    it.each([{ tpmClear: true }, { unconfigureCSME: true }])(
      'accepts both empty credentials without SSD erase: %o',
      async (options) => {
        expect(await getValidationErrors({ ...options, ssdPassword: '', psid: '' })).toHaveLength(0)
      }
    )

    it('accepts ssdPassword with secureEraseAllSSDs', async () => {
      const errors = await getValidationErrors({
        secureEraseAllSSDs: true,
        ssdPassword: 'mypassword'
      })
      expect(errors).toHaveLength(0)
    })

    it('accepts omitted ssdPassword', async () => {
      const errors = await getValidationErrors({ tpmClear: true })
      expect(errors).toHaveLength(0)
    })
  })

  describe('at-least-one-option requirement', () => {
    it('rejects an empty body', async () => {
      const errors = await getValidationErrors({})
      expect(errors.length).toBeGreaterThan(0)
      expect(errors.some((e) => e.msg === 'At least one erase option must be enabled')).toBe(true)
    })

    it('does not expose credentials in the whole-body validation error', async () => {
      const password = 'secret-password'
      const psid = 'secret-psid'
      const errors = await getValidationErrors({ ssdPassword: password, psid })

      expect(errors.some((error) => error.msg === 'At least one erase option must be enabled')).toBe(true)
      expect(errors.every((error) => !('value' in error))).toBe(true)
      expect(JSON.stringify(errors)).not.toContain(password)
      expect(JSON.stringify(errors)).not.toContain(psid)
    })

    it('rejects when all erase options are false', async () => {
      const errors = await getValidationErrors({
        secureEraseAllSSDs: false,
        tpmClear: false,
        restoreBIOSToEOM: false,
        unconfigureCSME: false
      })
      expect(errors.some((e) => e.msg === 'At least one erase option must be enabled')).toBe(true)
    })
  })

  describe('boolean type enforcement', () => {
    it('rejects string "true" for secureEraseAllSSDs', async () => {
      const errors = await getValidationErrors({ secureEraseAllSSDs: 'true' })
      expect(errors.some((e) => e.path === 'secureEraseAllSSDs')).toBe(true)
    })

    it('rejects string "false" for secureEraseAllSSDs', async () => {
      const errors = await getValidationErrors({ secureEraseAllSSDs: 'false', tpmClear: true })
      expect(errors.some((e) => e.path === 'secureEraseAllSSDs')).toBe(true)
    })

    it('rejects number 1 for tpmClear', async () => {
      const errors = await getValidationErrors({ tpmClear: 1 })
      expect(errors.some((e) => e.path === 'tpmClear')).toBe(true)
    })

    it('rejects string for restoreBIOSToEOM', async () => {
      const errors = await getValidationErrors({ restoreBIOSToEOM: 'yes', secureEraseAllSSDs: true })
      expect(errors.some((e) => e.path === 'restoreBIOSToEOM')).toBe(true)
    })

    it('rejects string for unconfigureCSME', async () => {
      const errors = await getValidationErrors({ unconfigureCSME: '1', secureEraseAllSSDs: true })
      expect(errors.some((e) => e.path === 'unconfigureCSME')).toBe(true)
    })
  })
})
