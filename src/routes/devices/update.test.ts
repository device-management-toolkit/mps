/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { vi, type MockInstance } from 'vitest'
import { MPSValidationError } from '../../utils/MPSValidationError.js'
import { updateDevice } from './update.js'
import { logger } from '../../logging/index.js'
import { Environment } from '../../utils/Environment.js'
import { config } from '../../test/helper/config.js'
let res: Express.Response
let statusSpy: MockInstance
let jsonSpy: MockInstance
let endSpy: MockInstance

beforeEach(() => {
  Environment.Config = { ...config, power_state_cache_enabled: true }
  res = {
    status: () => res,
    json: () => res,
    end: () => res
  }
  statusSpy = vi.spyOn(res as any, 'status')
  jsonSpy = vi.spyOn(res as any, 'json')
  endSpy = vi.spyOn(res as any, 'end')
})

afterEach(() => {
  vi.clearAllMocks()
  vi.resetModules()
})

describe('update', () => {
  const guid = '00000000-0000-0000-0000-000000000000'
  const errorSpy = vi.spyOn(logger, 'error')

  it('should set status to 404 if getById gets no result', async () => {
    const req = {
      db: {
        devices: {
          getById: vi.fn().mockReturnValue(null)
        }
      },
      body: {
        guid
      }
    }
    await updateDevice(req as any, res as any)
    expect(statusSpy).toHaveBeenCalledWith(404)
    expect(jsonSpy).toHaveBeenCalledWith({ error: 'NOT FOUND', message: `Device ID ${guid} not found` })
    expect(endSpy).toHaveBeenCalled()
  })

  it('should hide a previously cached power state in the response when the power state cache is disabled', async () => {
    Environment.Config.power_state_cache_enabled = false
    const device = { guid, powerState: 2, osPowerSavingState: 3, powerStateUpdatedAt: new Date('2026-01-01T00:00:00Z') }
    const req = {
      db: {
        devices: {
          getById: vi.fn().mockReturnValue(device),
          update: vi.fn().mockImplementation(async (d) => d)
        }
      },
      body: { guid }
    }
    await updateDevice(req as any, res as any)
    expect(statusSpy).toHaveBeenCalledWith(200)
    expect(jsonSpy).toHaveBeenCalledWith({
      guid,
      powerState: null,
      osPowerSavingState: null,
      powerStateUpdatedAt: null
    })
  })

  it('should set status to 200 if getById gets a result', async () => {
    const device = {} as any

    const req = {
      db: {
        devices: {
          getById: vi.fn().mockReturnValue(device),
          update: () => {}
        }
      },
      body: {
        guid
      }
    }
    const expectedDevice = { ...device, ...req.body }
    const updateSpy = vi.spyOn(req.db.devices, 'update').mockReturnValue(expectedDevice)
    await updateDevice(req as any, res as any)
    expect(updateSpy).toHaveBeenCalled()
    expect(statusSpy).toHaveBeenCalledWith(200)
    expect(jsonSpy).toHaveBeenCalledWith(expectedDevice)
    expect(endSpy).toHaveBeenCalled()
  })

  it('should set status to that of MPSValidationError if it occurs', async () => {
    const errorName = 'FakeMPSError'
    const errorMessage = 'This is a fake error'
    const errorStatus = 555
    const req = {
      db: {
        devices: {
          getById: vi.fn().mockImplementation(() => {
            throw new MPSValidationError(errorMessage, errorStatus, errorName)
          })
        }
      },
      body: {
        guid
      }
    }
    await updateDevice(req as any, res as any)
    expect(statusSpy).toHaveBeenCalled()
    expect(jsonSpy).toHaveBeenCalledWith({ error: errorName, message: errorMessage })
    expect(endSpy).toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalled()
  })

  it('should set status to 500 if error other than MPSValidationError occurs', async () => {
    const req = {
      db: {
        devices: {
          getById: vi.fn().mockImplementation(() => {
            throw new TypeError('fake error')
          })
        }
      },
      body: {
        guid
      }
    }
    await updateDevice(req as any, res as any)
    expect(statusSpy).toHaveBeenCalledWith(500)
    expect(endSpy).toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalled()
  })
})
