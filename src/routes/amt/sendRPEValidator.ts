/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { AMT } from '@device-management-toolkit/wsman-messages'
import { body, type ValidationChain } from 'express-validator'

const { RPEMaxSizes } = AMT

export const sendRPEValidator = (): ValidationChain[] => [
  body('secureEraseAllSSDs')
    .optional({ values: 'null' })
    .isBoolean({ strict: true })
    .withMessage('secureEraseAllSSDs must be a boolean'),
  body('tpmClear').optional({ values: 'null' }).isBoolean({ strict: true }).withMessage('tpmClear must be a boolean'),
  body('restoreBIOSToEOM')
    .optional({ values: 'null' })
    .isBoolean({ strict: true })
    .withMessage('restoreBIOSToEOM must be a boolean'),
  body('unconfigureCSME')
    .optional({ values: 'null' })
    .isBoolean({ strict: true })
    .withMessage('unconfigureCSME must be a boolean'),
  body()
    .custom((value) => {
      const { secureEraseAllSSDs, tpmClear, restoreBIOSToEOM, unconfigureCSME } = value
      if (!secureEraseAllSSDs && !tpmClear && !restoreBIOSToEOM && !unconfigureCSME) {
        throw new Error('At least one erase option must be enabled')
      }
      return true
    })
    .hide(),
  ...[
    { field: 'ssdPassword', name: 'SSD master password', maxBytes: RPEMaxSizes.SSDMasterPassword },
    { field: 'psid', name: 'PSID', maxBytes: RPEMaxSizes.PSID }
  ].map(({ field, name, maxBytes }) =>
    body(field)
      .optional({ values: 'null' })
      .hide()
      .isString()
      .withMessage(`${field} must be a string`)
      .bail()
      .custom((value: string, { req }) => {
        if (req.body.secureEraseAllSSDs === true && Buffer.byteLength(value, 'utf8') > maxBytes) {
          throw new Error(`${name} must not exceed ${maxBytes} bytes`)
        }
        return true
      })
  )
]
