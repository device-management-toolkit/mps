/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { vi, type MockInstance } from 'vitest'
import { logger } from './logging/logger.js'
import VaultSecretManagerService from './secrets/vault/index.js'
import { Environment } from './utils/Environment.js'
import { type IDB } from './interfaces/IDb.js'
import { type ISecretManagerService } from './interfaces/ISecretManagerService.js'
import { CertificateStartupError, Certificates } from './utils/certificates.js'
const backOffSpy = vi.fn()
const processServiceConfigsSpy = vi.fn().mockReturnValue(Promise.resolve())
const waitForServiceManagerSpy = vi.fn().mockReturnValue(Promise.resolve(true))
vi.mock('exponential-backoff', () => ({
  backOff: backOffSpy
}))
vi.mock('./consul/serviceManager.js', () => ({
  processServiceConfigs: processServiceConfigsSpy,
  waitForServiceManager: waitForServiceManagerSpy
}))
const indexFile = await import('./index.js')

describe('Index', () => {
  describe('loadConfig', () => {
    afterEach(() => {
      vi.clearAllMocks()
      vi.restoreAllMocks()
      vi.resetAllMocks()
    })
    let config

    beforeEach(() => {
      process.env.NODE_ENV = 'test'
      config = {
        common_name: 'localhost',
        port: 4433,
        country: 'US',
        company: 'NoCorp',
        listen_any: true,
        tls_offload: false,
        web_port: 3000,
        generate_certificates: true,
        web_admin_user: 'admin',
        web_admin_password: 'password',
        web_auth_enabled: true,
        vault_address: 'http://localhost:8200',
        vault_token: 'myroot',
        mqtt_address: '',
        secrets_path: 'secret/data/',
        cert_format: 'file',
        data_path: '../private/data.json',
        cert_path: '../private',
        jwt_secret: 'secret',
        jwt_issuer: '9EmRJTbIiIb4bIeSsmgcWIjrR6HyETqc',
        jwt_expiration: '1440',
        cors_origin: '*',
        cors_headers: '*',
        cors_methods: '*',
        db_provider: 'postgres',
        connection_string: 'postgresql://<USERNAME>:<PASSWORD>@localhost:5432/mpsdb?sslmode=no-verify',
        instance_name: 'localhost',
        mps_tls_config: {
          key: '../private/mpsserver-cert-private.key',
          cert: '../private/mpsserver-cert-public.crt',
          requestCert: true,
          rejectUnauthorized: false,
          minVersion: 'TLSv1',
          ciphers: null,
          secureOptions: ['SSL_OP_NO_SSLv2', 'SSL_OP_NO_SSLv3']
        },
        web_tls_config: {
          key: '../private/mpsserver-cert-private.key',
          cert: '../private/mpsserver-cert-public.crt',
          ca: ['../private/root-cert-public.crt'],
          secureOptions: [
            'SSL_OP_NO_SSLv2',
            'SSL_OP_NO_SSLv3',
            'SSL_OP_NO_COMPRESSION',
            'SSL_OP_CIPHER_SERVER_PREFERENCE',
            'SSL_OP_NO_TLSv1',
            'SSL_OP_NO_TLSv11'
          ]
        },
        consul_enabled: true,
        consul_host: 'localhost',
        consul_port: '8500',
        consul_key_prefix: 'MPS'
      }
      Environment.Config = config
    })
    it('Should exit setupServiceManager', async () => {
      // const waitSpy = vi.spyOn(svcMngr, 'waitForServiceManager')
      waitForServiceManagerSpy.mockImplementation(() => {
        throw new Error('Test error')
      })
      const mockExit = vi.spyOn(process, 'exit').mockImplementation((code) => code as never)
      await indexFile.setupServiceManager(config)
      expect(mockExit).toHaveBeenCalledWith(0)
      expect(waitForServiceManagerSpy).toHaveBeenCalled()
    })
    it('should pass setupServiceManager', async () => {
      await indexFile.setupServiceManager(config)
      expect(processServiceConfigsSpy).toHaveBeenCalled()
      expect(waitForServiceManagerSpy).toHaveBeenCalled()
    })

    it('should merge defaults and validate configuration loaded from Consul', async () => {
      processServiceConfigsSpy.mockImplementationOnce(async () => {
        Environment.Config = {
          ...config,
          power_state_refresh_interval: 'invalid',
          power_state_max_concurrent: 501
        }
      })

      await indexFile.setupServiceManager(config)

      expect(Environment.Config.power_state_refresh_interval).toBe(300)
      expect(Environment.Config.power_state_refresh_jitter).toBe(60)
      expect(Environment.Config.power_state_max_concurrent).toBe(20)
    })

    describe('power state refresh settings', () => {
      // a config that passes the unrelated checks in loadConfig
      const valid = { ...config, jwt_secret: 'secret', web_admin_user: 'admin', web_admin_password: 'P@ssw0rd' }
      let warnSpy: MockInstance

      beforeEach(() => {
        warnSpy = vi.spyOn(logger, 'warn')
      })

      it.each([[0], ['0']])('should turn background refresh off for an interval of %j', (value) => {
        const result = indexFile.loadConfig({ ...valid, power_state_refresh_interval: value })

        expect(result.power_state_refresh_interval).toBe(0)
        expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining('power_state_refresh_interval'))
      })

      it.each([
        [false],
        [null],
        [''],
        ['   '],
        [[]],
        [' 0 '],
        [true],
        [undefined],
        ['abc'],
        [29],
        [86401],
        [45.5]
      ])('should fall back to the default interval with a warning for %j', (value) => {
        const result = indexFile.loadConfig({ ...valid, power_state_refresh_interval: value })

        expect(result.power_state_refresh_interval).toBe(300)
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Invalid power_state_refresh_interval'))
      })

      it.each([
        [30, 30],
        ['45', 45],
        [86400, 86400]
      ])('should keep a valid interval of %j', (value, expected) => {
        const result = indexFile.loadConfig({ ...valid, power_state_refresh_interval: value })

        expect(result.power_state_refresh_interval).toBe(expected)
      })

      it.each([
        [0, 0],
        ['0', 0],
        [15, 15],
        ['90', 90]
      ])('should keep a jitter of %j', (value, expected) => {
        const result = indexFile.loadConfig({ ...valid, power_state_refresh_jitter: value })

        expect(result.power_state_refresh_jitter).toBe(expected)
        expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining('power_state_refresh_jitter'))
      })

      it.each([
        [false],
        [null],
        [''],
        ['   '],
        [[]],
        [true],
        [undefined],
        ['abc'],
        [-1],
        [1.5]
      ])('should fall back to the default jitter with a warning for %j', (value) => {
        const result = indexFile.loadConfig({ ...valid, power_state_refresh_jitter: value })

        expect(result.power_state_refresh_jitter).toBe(60)
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Invalid power_state_refresh_jitter'))
      })

      it.each([
        [1, 1],
        ['50', 50],
        [500, 500]
      ])('should keep a concurrency of %j', (value, expected) => {
        const result = indexFile.loadConfig({ ...valid, power_state_max_concurrent: value })

        expect(result.power_state_max_concurrent).toBe(expected)
        expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining('power_state_max_concurrent'))
      })

      it.each([
        [false],
        [null],
        [''],
        [[]],
        [true],
        [undefined],
        ['abc'],
        [0],
        [501],
        [2.5]
      ])('should fall back to the default concurrency with a warning for %j', (value) => {
        const result = indexFile.loadConfig({ ...valid, power_state_max_concurrent: value })

        expect(result.power_state_max_concurrent).toBe(20)
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Invalid power_state_max_concurrent'))
      })
    })

    it('should pass with config', () => {
      const result = indexFile.loadConfig(config)
      expect(result.web_tls_config).toEqual(config.web_tls_config)
    })

    it('Should fail with no jwt secret', () => {
      config.jwt_secret = ''
      const mockExit = vi.spyOn(process, 'exit').mockImplementation((number) => {
        throw new Error('process.exit: ' + number)
      })
      expect(() => {
        indexFile.loadConfig(config)
      }).toThrow()
      expect(mockExit).toHaveBeenCalledWith(1)
    })
    it('Should fail with no username or password if web_auth_enabled is set to true', () => {
      config.web_auth_enabled = true
      config.web_admin_user = 'admin'
      config.web_admin_password = ''
      config.jwt_secret = 'secret'
      const mockExit = vi.spyOn(process, 'exit').mockImplementation((number) => {
        throw new Error('process.exit: ' + number)
      })
      expect(() => {
        indexFile.loadConfig(config)
      }).toThrow()
      expect(mockExit).toHaveBeenCalledWith(1)
    })

    it('should accept valid mps_tls_config.mps_cert_key_size of 3072', () => {
      config.mps_tls_config = { mps_cert_key_size: 3072 }
      const result = indexFile.loadConfig(config)
      expect(result.mps_tls_config.mps_cert_key_size).toEqual(3072)
    })

    it('should accept valid mps_tls_config.mps_cert_key_size of 2048', () => {
      config.mps_tls_config = { mps_cert_key_size: 2048 }
      const result = indexFile.loadConfig(config)
      expect(result.mps_tls_config.mps_cert_key_size).toEqual(2048)
    })

    it('should accept valid mps_tls_config.mps_cert_key_size of 4096', () => {
      config.mps_tls_config = { mps_cert_key_size: 4096 }
      const result = indexFile.loadConfig(config)
      expect(result.mps_tls_config.mps_cert_key_size).toEqual(4096)
    })

    it('should use default 2048 for invalid mps_tls_config.mps_cert_key_size', () => {
      config.mps_tls_config = { mps_cert_key_size: 1024 }
      const result = indexFile.loadConfig(config)
      expect(result.mps_tls_config.mps_cert_key_size).toEqual(2048)
    })

    it('should use default 2048 for an empty mps_tls_config.mps_cert_key_size', () => {
      config.mps_tls_config = { mps_cert_key_size: '' }
      const result = indexFile.loadConfig(config)
      expect(result.mps_tls_config.mps_cert_key_size).toEqual(2048)
    })

    it('should use default 2048 when mps_tls_config.mps_cert_key_size is not provided', () => {
      config.mps_tls_config = {}
      const result = indexFile.loadConfig(config)
      expect(result.mps_tls_config.mps_cert_key_size).toEqual(2048)
    })

    it.each([
      [true, true],
      ['true', true],
      ['TRUE', true],
      [false, false],
      ['false', false],
      ['FALSE', false],
      [undefined, false]
    ])('should read power_state_cache_enabled %s as %s', (value, expected) => {
      config.power_state_cache_enabled = value
      const result = indexFile.loadConfig(config)
      expect(result.power_state_cache_enabled).toBe(expected)
    })

    it.each([
      'yes',
      1,
      ''
    ])('should use default false for invalid power_state_cache_enabled %s', (value) => {
      config.power_state_cache_enabled = value
      const result = indexFile.loadConfig(config)
      expect(result.power_state_cache_enabled).toBe(false)
    })

    it.each([
      [true, true],
      ['true', true],
      ['TRUE', true],
      [false, false],
      ['false', false],
      [undefined, false]
    ])('should read mps_tls_config.mps_cert_reissue_enabled %s as %s', (value, expected) => {
      config.mps_tls_config = { mps_cert_reissue_enabled: value }
      const result = indexFile.loadConfig(config)
      expect(result.mps_tls_config.mps_cert_reissue_enabled).toBe(expected)
    })

    it.each([
      'yes',
      1,
      ''
    ])('should use default false for invalid mps_tls_config.mps_cert_reissue_enabled %s', (value) => {
      config.mps_tls_config = { mps_cert_reissue_enabled: value }
      const result = indexFile.loadConfig(config)
      expect(result.mps_tls_config.mps_cert_reissue_enabled).toBe(false)
    })
  })

  describe('setupSignalHandling', () => {
    let secretManagerService: VaultSecretManagerService = null
    let config

    beforeEach(() => {
      vi.clearAllMocks()
      config = {
        common_name: 'localhost',
        port: 4433,
        country: 'US',
        company: 'NoCorp',
        listen_any: true,
        tls_offload: false,
        web_port: 3000,
        generate_certificates: false,
        web_admin_user: 'admin',
        web_admin_password: 'password',
        web_auth_enabled: true,
        vault_address: 'http://localhost:8200',
        vault_token: 'myroot',
        mqtt_address: '',
        secrets_path: 'secret/data/',
        cert_format: 'raw',
        data_path: '../private/data.json',
        cert_path: '../private',
        jwt_secret: 'secret',
        jwt_issuer: '9EmRJTbIiIb4bIeSsmgcWIjrR6HyETqc',
        jwt_expiration: '1440',
        cors_origin: '*',
        cors_headers: '*',
        cors_methods: '*',
        db_provider: 'postgres',
        connection_string: '',
        instance_name: 'localhost',
        mps_tls_config: {
          key: '../private/mpsserver-cert-private.key',
          cert: '../private/mpsserver-cert-public.crt',
          requestCert: true,
          rejectUnauthorized: false,
          minVersion: 'TLSv1',
          ciphers: null,
          secureOptions: ['SSL_OP_NO_SSLv2', 'SSL_OP_NO_SSLv3']
        },
        web_tls_config: {
          key: '../private/mpsserver-cert-private.key',
          cert: '../private/mpsserver-cert-public.crt',
          ca: ['../private/root-cert-public.crt'],
          secureOptions: [
            'SSL_OP_NO_SSLv2',
            'SSL_OP_NO_SSLv3',
            'SSL_OP_NO_COMPRESSION',
            'SSL_OP_CIPHER_SERVER_PREFERENCE',
            'SSL_OP_NO_TLSv1',
            'SSL_OP_NO_TLSv11'
          ]
        }
      }
      Environment.Config = config
      secretManagerService = new VaultSecretManagerService(logger)
      vi.spyOn(secretManagerService.gotClient, 'get').mockImplementation(
        () =>
          ({
            json: vi.fn(() => null)
          }) as any
      )
    })
    it('should pass with config', async () => {
      const result = await indexFile.loadCertificates(secretManagerService)
      expect(result.mps_tls_config.requestCert).toEqual(true)
    })

    describe('with generated certificates', () => {
      beforeEach(() => {
        Environment.Config = { ...config, generate_certificates: true }
      })

      it.each([
        [
          'the stored certificates cannot be used',
          { getMPSCerts: async () => ({ web_tls_config: {}, mps_tls_config: {} }) }
        ],
        [
          'the secret store cannot be read',
          {
            getMPSCerts: async () => {
              throw new CertificateStartupError('secret store unavailable')
            }
          }
        ]
      ])('should exit with code 1 when %s', async (_label, secrets) => {
        const writeSpy = vi.fn()
        const mockExit = vi.spyOn(process, 'exit').mockImplementation((code) => {
          throw new Error('process.exit: ' + code)
        })
        const errorSpy = vi.spyOn(logger, 'error')

        await expect(
          indexFile.loadCertificates({ ...secrets, writeSecretWithObject: writeSpy } as any)
        ).rejects.toThrow('process.exit: 1')

        expect(mockExit).toHaveBeenCalledWith(1)
        expect(errorSpy).toHaveBeenCalled()
        expect(writeSpy).not.toHaveBeenCalled()
      })

      it('should exit with code 1 when initial certificate persistence fails', async () => {
        vi.spyOn(Certificates.prototype, 'generateCertificates').mockReturnValue({} as any)
        const mockExit = vi.spyOn(process, 'exit').mockImplementation((code) => {
          throw new Error('process.exit: ' + code)
        })
        const errorSpy = vi.spyOn(logger, 'error')
        const secrets = {
          getMPSCerts: async () => null,
          writeSecretWithObject: async () => false
        }

        await expect(indexFile.loadCertificates(secrets as any)).rejects.toThrow('process.exit: 1')

        expect(mockExit).toHaveBeenCalledWith(1)
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('MPS certificates could not be written'))
      })

      it('should rethrow other errors without exiting', async () => {
        const mockExit = vi.spyOn(process, 'exit').mockImplementation((code) => {
          throw new Error('process.exit: ' + code)
        })
        const secrets = {
          getMPSCerts: async () => {
            throw new Error('unexpected')
          }
        }

        await expect(indexFile.loadCertificates(secrets as any)).rejects.toThrow('unexpected')
        expect(mockExit).not.toHaveBeenCalled()
      })
    })
  })

  it('should wait for db', async () => {
    let shouldBeOk = false
    const dbMock: IDB = {
      query: vi.fn(() => {
        if (shouldBeOk) return null
        shouldBeOk = true
        throw new Error('error')
      })
    } as any
    await indexFile.waitForDB(dbMock)
    expect(backOffSpy).toHaveBeenCalled()
  })

  it('should wait for secret provider', async () => {
    let shouldBeOk = false
    const secretMock: ISecretManagerService = {
      health: vi.fn(() => {
        if (shouldBeOk) return null
        shouldBeOk = true
        throw new Error('error')
      })
    } as any
    await indexFile.waitForSecretProvider(secretMock)
    expect(backOffSpy).toHaveBeenCalled()
  })
})
