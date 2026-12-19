/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { migrateTenantSecrets } from './secrets/tenantMigration.js'

import { processServiceConfigs, waitForServiceManager } from './consul/serviceManager.js'
import { logger } from './logging/index.js'
import { type configType, type certificatesType } from './models/Config.js'
import {
  Certificates,
  CertificateStartupError,
  getPemKeySize,
  getRootKeySize,
  resolveMpsTlsPolicy
} from './utils/certificates.js'
import { web, mps } from './utils/tlsConfiguration.js'
import { parseValue } from './utils/parseEnvValue.js'
import rc from 'rc'
import { Environment } from './utils/Environment.js'
import { MqttProvider } from './utils/MqttProvider.js'
import { type ISecretManagerService } from './interfaces/ISecretManagerService.js'
import { type IServiceManager } from './interfaces/IServiceManager.js'
import { DbCreatorFactory } from './factories/DbCreatorFactory.js'
import { SecretManagerCreatorFactory } from './factories/SecretManagerCreatorFactory.js'
import { type IDB } from './interfaces/IDb.js'
import { WebServer } from './server/webserver.js'
import { MPSServer } from './server/mpsserver.js'
import { backOff } from 'exponential-backoff'
import { ConsulService } from './consul/consul.js'
import {
  DEFAULT_CIRA_WINDOW,
  MIN_CIRA_WINDOW,
  MAX_CIRA_WINDOW,
  DEFAULT_MPS_CERT_KEY_SIZE,
  ALLOWED_MPS_CERT_KEY_SIZES,
  DEFAULT_POWER_STATE_REFRESH_INTERVAL,
  MIN_POWER_STATE_REFRESH_INTERVAL,
  MAX_POWER_STATE_REFRESH_INTERVAL,
  DEFAULT_POWER_STATE_REFRESH_JITTER,
  DEFAULT_POWER_STATE_MAX_CONCURRENT,
  MAX_POWER_STATE_MAX_CONCURRENT
} from './utils/constants.js'

export async function main(): Promise<void> {
  try {
    // To merge ENV variables. consider after lower-casing ENV since our config keys are lowercase
    process.env = Object.keys(process.env).reduce((destination, key) => {
      destination[key.toLowerCase()] = parseValue(process.env[key])
      return destination
    }, {})
    // build config object
    const config: configType = rc('mps')
    Environment.Config = loadConfig(config)

    await setupServiceManager(config)

    // DB initialization
    const newDB = new DbCreatorFactory()
    const db = await newDB.getDb()
    // wait for db to be ready
    await waitForDB(db)

    await setupSignalHandling(db)

    // Secret store initialization
    const newSecrets = new SecretManagerCreatorFactory()
    const secrets = await newSecrets.getSecretManager(logger)

    // wait for secret provider to be ready
    await waitForSecretProvider(secrets)

    // Move legacy secrets of tenant-owned devices into their tenant partition (no-op when off)
    await migrateTenantSecrets(db, secrets)

    const certs = await loadCertificates(secrets)
    // MQTT Connection - Creates a static connection to be access across MPS
    const mqtt: MqttProvider = new MqttProvider()
    mqtt.connectBroker()

    const mpsServer = new MPSServer(certs, db, secrets)
    const webServer = new WebServer(secrets, certs)

    mpsServer.listen()
    webServer.listen()
  } catch (error) {
    logger.error('Error starting MPS microservice. Check server logs.')
    logger.error(error as string)
  }
}

export async function setupServiceManager(config: configType): Promise<void> {
  if (config.consul_enabled) {
    const consul: IServiceManager = new ConsulService(config.consul_host, parseInt(config.consul_port, 10))
    try {
      await waitForServiceManager(consul, 'consul')
      // Store or update configs
      await processServiceConfigs(consul, config)
      // Consul replaces Environment.Config with its stored JSON. Merge in any
      // newly introduced defaults, then validate the effective remote values.
      Environment.Config = loadConfig({ ...config, ...Environment.Config })
    } catch (err) {
      logger.error(`Unable to reach consul: ${err}  -  Exiting process.`)
      process.exit(0)
    }
  }
}

export async function waitForDB(db: IDB): Promise<any> {
  return await backOff(async () => await db.query('SELECT 1'), {
    retry: (e: any, attemptNumber: number) => {
      logger.info(`waiting for db[${attemptNumber}] ${e.code || e.message || e}`)
      return true
    }
  })
}

export async function waitForSecretProvider(secrets: ISecretManagerService): Promise<any> {
  return await backOff(async () => await secrets.health(), {
    retry: (e: any, attemptNumber: number) => {
      logger.info(`waiting for secret provider[${attemptNumber}] ${e.message || e.code || e}`)
      return true
    }
  })
}

export function loadConfig(config: any): configType {
  // To merge ENV variables. consider after lower-casing ENV since our config keys are lowercase
  // Web auth check
  if (config.web_auth_enabled) {
    if (!config.web_admin_password || !config.web_admin_user) {
      logger.error(
        'If auth enabled is set to true, Web admin username and password are mandatory. Make sure to set values for these variables.'
      )
      process.exit(1)
    }
  }
  // JWT check
  if (!config.jwt_secret) {
    logger.error('jwt secret is mandatory.')
    process.exit(1)
  }

  config.instance_name = config.instance_name === '{{.Task.Name}}' ? 'mps' : config.instance_name

  // Opt-in tenant partition for secret paths (see utils/secretPaths.ts). Must match RPS.
  config.secrets_tenant_partition =
    config.secrets_tenant_partition === true || config.secrets_tenant_partition === 'true'

  // cira_window_size check
  const windowsize = Number(config.cira_window_size)
  if (!Number.isInteger(windowsize) || windowsize < MIN_CIRA_WINDOW || windowsize > MAX_CIRA_WINDOW) {
    logger.warn(`Invalid cira_window_size "${config.cira_window_size}", using default ${DEFAULT_CIRA_WINDOW}`)
    config.cira_window_size = DEFAULT_CIRA_WINDOW
  } else {
    config.cira_window_size = windowsize
  }

  // power_state_cache_enabled check: only true (or "true" in any case, from an env var) enables the power state cache
  const cacheEnabled = config.power_state_cache_enabled
  if (cacheEnabled === true || String(cacheEnabled).toLowerCase() === 'true') {
    config.power_state_cache_enabled = true
  } else {
    if (cacheEnabled != null && cacheEnabled !== false && String(cacheEnabled).toLowerCase() !== 'false') {
      logger.warn(`Invalid power_state_cache_enabled "${cacheEnabled}", using default false`)
    }
    config.power_state_cache_enabled = false
  }

  // power state refresh checks
  // an interval of 0 disables background power state refresh entirely; only an explicit 0 or "0" counts
  const refreshInterval = config.power_state_refresh_interval
  config.power_state_refresh_interval =
    refreshInterval === 0 || refreshInterval === '0'
      ? 0
      : clampInteger(
          refreshInterval,
          'power_state_refresh_interval',
          DEFAULT_POWER_STATE_REFRESH_INTERVAL,
          MIN_POWER_STATE_REFRESH_INTERVAL,
          MAX_POWER_STATE_REFRESH_INTERVAL
        )
  config.power_state_refresh_jitter = clampInteger(
    config.power_state_refresh_jitter,
    'power_state_refresh_jitter',
    DEFAULT_POWER_STATE_REFRESH_JITTER,
    0,
    Number.MAX_SAFE_INTEGER
  )
  config.power_state_max_concurrent = clampInteger(
    config.power_state_max_concurrent,
    'power_state_max_concurrent',
    DEFAULT_POWER_STATE_MAX_CONCURRENT,
    1,
    MAX_POWER_STATE_MAX_CONCURRENT
  )

  // Ensure mps_tls_config exists
  if (!config.mps_tls_config) {
    config.mps_tls_config = {}
  }

  // mps_cert_key_size check in mps_tls_config
  if (config.mps_tls_config.mps_cert_key_size != null) {
    const certKeySize = Number(config.mps_tls_config.mps_cert_key_size)
    if (!ALLOWED_MPS_CERT_KEY_SIZES.includes(certKeySize)) {
      logger.warn(
        `Invalid mps_tls_config.mps_cert_key_size "${config.mps_tls_config.mps_cert_key_size}", using default ${DEFAULT_MPS_CERT_KEY_SIZE}. Allowed values: ${ALLOWED_MPS_CERT_KEY_SIZES.join(', ')}`
      )
      config.mps_tls_config.mps_cert_key_size = DEFAULT_MPS_CERT_KEY_SIZE
    } else {
      config.mps_tls_config.mps_cert_key_size = certKeySize
    }
  } else {
    config.mps_tls_config.mps_cert_key_size = DEFAULT_MPS_CERT_KEY_SIZE
  }

  // legacy_compatible_ciphers defaults to true; only an explicit false (or "false" from an env var) disables it
  const legacyCiphers = config.mps_tls_config.legacy_compatible_ciphers
  const legacyCiphersText = String(legacyCiphers).toLowerCase()
  if (legacyCiphers === false || (typeof legacyCiphers === 'string' && legacyCiphersText === 'false')) {
    config.mps_tls_config.legacy_compatible_ciphers = false
  } else {
    if (legacyCiphers != null && legacyCiphersText !== 'true') {
      logger.warn(`Invalid mps_tls_config.legacy_compatible_ciphers value "${legacyCiphers}", using true`)
    }
    config.mps_tls_config.legacy_compatible_ciphers = true
  }

  // mps_cert_reissue_enabled check in mps_tls_config: only an explicit true (or "true" from an env var) enables reissue
  const reissueEnabled = config.mps_tls_config.mps_cert_reissue_enabled
  if (reissueEnabled === true || String(reissueEnabled).toLowerCase() === 'true') {
    config.mps_tls_config.mps_cert_reissue_enabled = true
  } else {
    if (reissueEnabled != null && reissueEnabled !== false && String(reissueEnabled).toLowerCase() !== 'false') {
      logger.warn(`Invalid mps_tls_config.mps_cert_reissue_enabled "${reissueEnabled}", using default false`)
    }
    config.mps_tls_config.mps_cert_reissue_enabled = false
  }

  logger.silly(`Updated config... ${JSON.stringify(config, null, 2)}`)
  return config
}

// Number() turns false, null, '' and [] into 0, which would pass for a real setting.
// Accept only numbers and non-blank strings; anything else is not a number.
function toNumber(value: any): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string' && value.trim() !== '') return Number(value)
  return NaN
}

// an integer setting between min and max; anything else falls back to the default with a warning
function clampInteger(value: any, name: string, fallback: number, min: number, max: number): number {
  const parsed = toNumber(value)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    logger.warn(`Invalid ${name} "${value}", using default ${fallback}`)
    return fallback
  }
  return parsed
}

async function setupSignalHandling(db: IDB): Promise<void> {
  // Cleans the DB before exit when it listens to the signals
  const signals = [
    'SIGINT',
    'exit',
    'uncaughtException',
    'SIGTERM',
    'SIGHUP'
  ]
  signals.forEach((signal) => {
    process.on(signal, async () => {
      logger.debug('signal received :', signal)
      if (db?.devices != null) {
        // ensure db is not null and devices exists
        await db.devices.clearInstanceStatus(Environment.Config.instance_name)
      }
      MqttProvider.endBroker()
      if (signal !== 'exit') {
        setTimeout(() => process.exit(), 1000)
      }
    })
  })
}

export async function loadCertificates(secrets: ISecretManagerService): Promise<certificatesType> {
  // path where Self-signed certificates are generated
  let certs: certificatesType
  // Certificate Configuration and Operations
  const certificates = new Certificates(Environment.Config, secrets)
  if (!Environment.Config.generate_certificates) {
    if (Environment.Config.cert_format === 'raw') {
      // if you want to read the cert raw from variable.
      logger.debug('using cert format raw')

      if (Environment.Config.mps_tls_config) {
        Environment.Config.mps_tls_config.key = Environment.Config.tls_cert_key
        Environment.Config.mps_tls_config.cert = Environment.Config.tls_cert
      } else {
        Environment.Config.mps_tls_config = {
          cert: Environment.Config.tls_cert,
          key: Environment.Config.tls_cert_key,
          minVersion: Environment.Config.mps_tls_config.minVersion,
          requestCert: true,
          rejectUnauthorized: false
        }
      }

      if (Environment.Config.web_tls_config) {
        Environment.Config.web_tls_config.key = Environment.Config.web_tls_cert_key
        Environment.Config.web_tls_config.cert = Environment.Config.web_tls_cert
        Environment.Config.web_tls_config.ca = Environment.Config.web_tls_cert_ca
      } else {
        Environment.Config.web_tls_config = {
          ca: Environment.Config.web_tls_cert_ca,
          cert: Environment.Config.web_tls_cert,
          key: Environment.Config.web_tls_cert_key
        }
      }

      certs = { mps_tls_config: Environment.Config.mps_tls_config, web_tls_config: Environment.Config.web_tls_config }
    } else {
      // else read the certs from files
      logger.debug('using cert from file')
      certs = { mps_tls_config: mps(), web_tls_config: web() }
    }
    logger.debug('Loaded existing certificates')
  } else {
    try {
      certs = await certificates.getCertificates()
    } catch (error) {
      if (error instanceof CertificateStartupError) {
        // the stored certificates can't be used and must not be regenerated: exit so the failure is visible to the operator
        logger.error(error.message)
        process.exit(1)
      }
      throw error
    }
  }
  // The configuration decides the TLS version and ciphers at every start, also over the settings stored in MPSCerts.
  // Only those two values change; the stored certificates and keys are used as they are.
  // In file mode, private/mpstlsconfig.json is operator configuration too, so its values take precedence.
  const configuredTls = Environment.Config.mps_tls_config
  const fileTls =
    !Environment.Config.generate_certificates && Environment.Config.cert_format !== 'raw'
      ? certs.mps_tls_config
      : undefined
  const effective = resolveMpsTlsPolicy({
    ...configuredTls,
    minVersion: fileTls?.minVersion ?? configuredTls.minVersion,
    ciphers: fileTls?.ciphers ?? configuredTls.ciphers
  })
  const stored = certs.mps_tls_config
  if (
    Environment.Config.generate_certificates &&
    (stored.minVersion !== effective.minVersion || stored.ciphers !== effective.ciphers)
  ) {
    logger.warn(
      `Stored MPS TLS settings differ from the configuration and are overridden: ` +
        `minVersion ${stored.minVersion} -> ${effective.minVersion}, ciphers ${stored.ciphers} -> ${effective.ciphers}`
    )
  }
  logger.info(
    `MPS TLS policy: minVersion=${effective.minVersion}, legacy_compatible_ciphers=${Environment.Config.mps_tls_config.legacy_compatible_ciphers !== false}, ` +
      `ciphers=${effective.ciphers}`
  )
  certs = { ...certs, mps_tls_config: { ...stored, ...effective } }
  const leafSize = getPemKeySize(certs.mps_tls_config.cert)
  const rootSize = getRootKeySize(certs.web_tls_config?.ca, certs.mps_tls_config.cert)
  logger.info(`MPS certificate key sizes: leaf=${leafSize ?? 'unknown'} bits, root=${rootSize ?? 'unknown'} bits`)
  logger.debug('certs loaded..')
  return certs
}

if (process.env.NODE_ENV !== 'test') {
  main()
    .then()
    .catch((err) => {
      logger.error(err)
    })
}
