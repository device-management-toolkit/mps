/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

/**
 * @fileoverview Script Compiler / Decompiler / Runner
 * @author Ylian Saint-Hilaire
 * @copyright Intel Corporation 2018
 * @license Apache-2.0
 * @version v0.1.0e
 */

import { logger, messages } from '../logging/index.js'
import {
  type certificatesType,
  type mpsConfigType,
  type webConfigType,
  type certAndKeyType,
  type configType
} from '../models/Config.js'
import forge from 'node-forge'
import { X509Certificate } from 'node:crypto'
import { type ISecretManagerService } from '../interfaces/ISecretManagerService.js'
import { DEFAULT_MPS_CERT_KEY_SIZE, ALLOWED_MPS_CERT_KEY_SIZES } from './constants.js'

// The stored MPS certificates exist but cannot be used, or cannot be read from the secret store. Startup must stop:
// generating new ones would replace the root that every provisioned device trusts.
export class CertificateStartupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CertificateStartupError'
  }
}

// RSA key size in bits of a PEM certificate (the first one, if given a list), or null if it can't be read.
export function getPemKeySize(pem: string | string[] | undefined): number | null {
  const certPem = Array.isArray(pem) ? pem[0] : pem
  if (typeof certPem !== 'string') {
    return null
  }
  try {
    const cert = forge.pki.certificateFromPem(certPem)
    return (cert.publicKey as forge.pki.rsa.PublicKey).n.bitLength()
  } catch (error) {
    return null
  }
}

export const SECURE_MPS_CIPHERS = [
  'ECDHE-ECDSA-AES256-GCM-SHA384',
  'ECDHE-RSA-AES256-GCM-SHA384',
  'DHE-RSA-AES256-GCM-SHA384',
  'TLS_AES_256_GCM_SHA384',
  'TLS_AES_128_GCM_SHA256'
].join(':')
export const LEGACY_SUPPORT_CIPHERS = 'HIGH:!aNULL:!eNULL:!EXPORT:!DES:!RC4:!MD5:!PSK:!SRP:!CAMELLIA:@SECLEVEL=0'
// Cipher AMT 12 needs for CIRA; appended when legacy_compatible_ciphers is enabled
export const AMT12_CIPHER = 'AES128-GCM-SHA256'
export const DEFAULT_MPS_TLS_MIN_VERSION = 'TLSv1.2'
const MPS_TLS_VERSIONS = [
  'TLSv1',
  'TLSv1.1',
  'TLSv1.2',
  'TLSv1.3'
]

// TLS version and cipher list MPS applies to CIRA connections, built from the configuration only.
// A configured ciphers list wins; otherwise TLS 1.2+ uses the strong list and TLS 1.0/1.1 the permissive one.
export function resolveMpsTlsPolicy(tlsConfig: Partial<mpsConfigType> | undefined): {
  minVersion: string
  ciphers: string
} {
  const minVersion = tlsConfig?.minVersion ?? DEFAULT_MPS_TLS_MIN_VERSION
  if (!MPS_TLS_VERSIONS.includes(minVersion)) {
    throw new Error(`Invalid MPS TLS minVersion: ${minVersion}`)
  }
  let ciphers: string =
    tlsConfig?.ciphers ||
    (minVersion === 'TLSv1.2' || minVersion === 'TLSv1.3' ? SECURE_MPS_CIPHERS : LEGACY_SUPPORT_CIPHERS)
  if (tlsConfig?.legacy_compatible_ciphers !== false && !ciphers.split(':').includes(AMT12_CIPHER)) {
    ciphers = `${ciphers}:${AMT12_CIPHER}`
  }
  return { minVersion, ciphers }
}

const PEM_BEGIN = '-----BEGIN CERTIFICATE-----'
const PEM_END = '-----END CERTIFICATE-----'

// Splits PEM text into its certificate blocks with a linear scan (no regex backtracking on untrusted input)
function splitPemCertificates(text: string): string[] {
  const blocks: string[] = []
  let position = 0
  for (;;) {
    const start = text.indexOf(PEM_BEGIN, position)
    if (start < 0) break
    const end = text.indexOf(PEM_END, start + PEM_BEGIN.length)
    if (end < 0) break
    position = end + PEM_END.length
    blocks.push(text.slice(start, position))
  }
  return blocks
}

export function getRootKeySize(ca: string | string[], ciraChain: string): number | null {
  const parseCertificates = (value: string | string[]): X509Certificate[] =>
    (Array.isArray(value) ? value : [value])
      .filter((entry): entry is string => typeof entry === 'string')
      .flatMap(splitPemCertificates)
      .map((pem) => new X509Certificate(pem))

  try {
    const chain = parseCertificates(ciraChain)
    if (chain.length === 0) return null
    const candidates = [...chain.slice(1), ...parseCertificates(ca)]
    const pending = [chain[0]]
    const visited = new Set<string>()
    while (pending.length > 0) {
      const cert = pending.pop()
      if (visited.has(cert.fingerprint256)) continue
      visited.add(cert.fingerprint256)
      if (cert.ca && cert.checkIssued(cert) && cert.verify(cert.publicKey)) {
        return cert.publicKey.asymmetricKeyDetails?.modulusLength ?? null
      }
      for (const issuer of candidates) {
        if (issuer.ca && cert.checkIssued(issuer) && cert.verify(issuer.publicKey)) {
          pending.push(issuer)
        }
      }
    }
  } catch {
    return null
  }
  return null
}

export class Certificates {
  constructor(
    private readonly config: configType,
    private readonly secrets: ISecretManagerService
  ) {
    this.config = config
    this.secrets = secrets
  }

  async getCertificates(): Promise<certificatesType> {
    let certificates: certificatesType = await this.secrets.getMPSCerts()
    if (certificates == null) {
      certificates = this.generateCertificates()
      await this.storeCertificates(certificates)
    } else {
      // never continue without, or regenerate, an existing deployment's certificates: devices trust the stored root
      this.validateStoredCertificates(certificates)
      if (this.config.mps_tls_config?.mps_cert_reissue_enabled === true) {
        certificates = await this.reissueLeafIfNeeded(certificates)
      } else {
        // with reissue disabled the stored root and leaf are served unchanged
        this.warnIfLeafKeySizeDiffers(certificates)
      }
    }
    this.logCertificateKeySizes(certificates)
    return certificates // return mps and web certificates
  }

  // Throws when any stored certificate or key is missing or cannot be parsed, naming each one.
  validateStoredCertificates(certificates: certificatesType): void {
    const problems: string[] = []
    const check = (name: string, pem: string | string[] | undefined, parse: (pem: string) => unknown): void => {
      const value = Array.isArray(pem) ? pem[0] : pem
      if (typeof value !== 'string' || value === '') {
        problems.push(`${name} is missing`)
        return
      }
      try {
        parse(value)
      } catch (error) {
        problems.push(`${name} cannot be read`)
      }
    }
    const certificate = (pem: string): unknown => forge.pki.certificateFromPem(pem)
    const privateKey = (pem: string): unknown => forge.pki.privateKeyFromPem(pem)

    check('root certificate (web_tls_config.ca)', certificates?.web_tls_config?.ca, certificate)
    check('root key (root_key)', certificates?.root_key, privateKey)
    check('leaf certificate (web_tls_config.cert)', certificates?.web_tls_config?.cert, certificate)
    check('leaf key (web_tls_config.key)', certificates?.web_tls_config?.key, privateKey)
    check('leaf certificate (mps_tls_config.cert)', certificates?.mps_tls_config?.cert, certificate)
    check('leaf key (mps_tls_config.key)', certificates?.mps_tls_config?.key, privateKey)

    if (problems.length > 0) {
      throw new CertificateStartupError(`${messages.MPS_STORED_CERTIFICATES_INVALID}: ${problems.join('; ')}`)
    }
  }

  // with reissue disabled, a changed mps_cert_key_size has no effect, so say so rather than let it look applied.
  warnIfLeafKeySizeDiffers(certificates: certificatesType): void {
    const configuredKeySize = this.config.mps_tls_config?.mps_cert_key_size
    const storedKeySize = getPemKeySize(certificates.mps_tls_config?.cert)
    if (storedKeySize != null && configuredKeySize != null && storedKeySize !== configuredKeySize) {
      logger.warn(
        `${messages.MPS_LEAF_CERTIFICATE_KEY_SIZE_MISMATCH}: stored leaf is ${storedKeySize}-bit, mps_cert_key_size is ${configuredKeySize}-bit. Set mps_tls_config.mps_cert_reissue_enabled to true to reissue the leaf`
      )
    }
  }

  // logs the leaf and root key sizes being served at startup, so the configured size can be confirmed from the log rather than assumed from config.
  logCertificateKeySizes(certificates: certificatesType): void {
    const leafKeySize = getPemKeySize(certificates.mps_tls_config?.cert)
    const rootKeySize = getPemKeySize(certificates.web_tls_config?.ca)
    logger.info(
      `${messages.MPS_CERTIFICATE_KEY_SIZES}: leaf=${leafKeySize ?? 'unknown'}-bit, root=${rootKeySize ?? 'unknown'}-bit`
    )
  }

  // reissue the leaf alone under the existing root whenever its key size differs from mps_cert_key_size, up or down
  // (AMT 12 refuses 3072, so lowering must work too); the root is never regenerated, and missing or unreadable stored
  // certificates throw instead of being worked around.
  async reissueLeafIfNeeded(certificates: certificatesType): Promise<certificatesType> {
    const configuredKeySize = this.config.mps_tls_config?.mps_cert_key_size
    const targetKeySize = ALLOWED_MPS_CERT_KEY_SIZES.includes(configuredKeySize)
      ? configuredKeySize
      : DEFAULT_MPS_CERT_KEY_SIZE
    this.validateStoredCertificates(certificates)

    const rootPem = certificates.web_tls_config.ca
    const rootCert = forge.pki.certificateFromPem(Array.isArray(rootPem) ? rootPem[0] : (rootPem as string))
    const rootKey = forge.pki.privateKeyFromPem(certificates.root_key) as forge.pki.rsa.PrivateKey
    // a valid but different key (e.g. after a partial restore) would sign a leaf the stored root cannot verify
    const rootPublicKey = rootCert.publicKey as forge.pki.rsa.PublicKey
    if (rootKey.n.compareTo(rootPublicKey.n) !== 0 || rootKey.e.compareTo(rootPublicKey.e) !== 0) {
      throw new CertificateStartupError(
        `${messages.MPS_STORED_CERTIFICATES_INVALID}: root key (root_key) does not match the root certificate (web_tls_config.ca)`
      )
    }
    const leafCert = forge.pki.certificateFromPem(certificates.mps_tls_config.cert)
    const currentKeySize = (leafCert.publicKey as forge.pki.rsa.PublicKey).n.bitLength()

    if (currentKeySize === targetKeySize) {
      return certificates
    }

    logger.info(`${messages.REISSUING_MPS_LEAF_CERTIFICATE}: ${currentKeySize}-bit -> ${targetKeySize}-bit`)
    const leafCertAndKey: certAndKeyType = this.IssueWebServerCertificate(
      { cert: rootCert, key: rootKey },
      false,
      this.config.common_name,
      this.config.country,
      this.config.organization,
      null,
      targetKeySize
    )
    const mpsCertificate = forge.pki.certificateToPem(leafCertAndKey.cert)
    const mpsPrivateKey = forge.pki.privateKeyToPem(leafCertAndKey.key)

    const updatedCertificates: certificatesType = {
      ...certificates,
      mps_tls_config: { ...certificates.mps_tls_config, cert: mpsCertificate, key: mpsPrivateKey },
      web_tls_config: { ...certificates.web_tls_config, cert: mpsCertificate, key: mpsPrivateKey }
    }
    try {
      await this.storeCertificates(updatedCertificates)
    } catch (error) {
      logger.warn(`${messages.MPS_LEAF_CERTIFICATE_PERSIST_FAILED}: ${error}`)
    }
    return updatedCertificates
  }

  generateCertificates(): certificatesType {
    logger.info(messages.GENERATING_ROOT_CERTIFICATE)
    const rootCertAndKey: certAndKeyType = this.GenerateRootCertificate(true, 'MPSRoot', null, null, true)
    const rootCertificate = forge.pki.certificateToPem(rootCertAndKey.cert)
    const rootPrivateKey = forge.pki.privateKeyToPem(rootCertAndKey.key)

    logger.info(messages.GENERATING_MPS_CERTIFICATE)

    // Use the configured leaf key size, or the default when it is missing or invalid
    const configuredKeySize = this.config.mps_tls_config?.mps_cert_key_size
    const mpsKeySize = ALLOWED_MPS_CERT_KEY_SIZES.includes(configuredKeySize)
      ? configuredKeySize
      : DEFAULT_MPS_CERT_KEY_SIZE

    const mpsCertAndKey: certAndKeyType = this.IssueWebServerCertificate(
      rootCertAndKey,
      false,
      this.config.common_name,
      this.config.country,
      this.config.organization,
      null,
      mpsKeySize
    )
    const mpsCertificate = forge.pki.certificateToPem(mpsCertAndKey.cert)
    const mpsPrivateKey = forge.pki.privateKeyToPem(mpsCertAndKey.key)

    // Set MPS TLS Configuration
    const mpsConfig: mpsConfigType = {
      cert: mpsCertificate,
      key: mpsPrivateKey,
      ...resolveMpsTlsPolicy(this.config.mps_tls_config),
      requestCert: true,
      rejectUnauthorized: false
    }
    // Set WebServer TLS Configuration
    const webConfig: webConfigType = { ca: rootCertificate, cert: mpsCertificate, key: mpsPrivateKey }
    const certificates: certificatesType = {
      mps_tls_config: mpsConfig,
      web_tls_config: webConfig,
      root_key: rootPrivateKey
    }
    return certificates // return mps and web certificates
  }

  async storeCertificates(certificates: certificatesType): Promise<void> {
    const data = {
      data: certificates
    }
    // the secret provider reports a failed write by resolving false rather than rejecting
    const written = await this.secrets.writeSecretWithObject('MPSCerts', data)
    if (!written) {
      throw new CertificateStartupError(messages.MPS_CERTIFICATES_WRITE_FAILED)
    }
  }

  GenerateRootCertificate = (
    addThumbPrintToName: boolean,
    commonName: string,
    country: string,
    organization: string,
    strong: boolean
  ): any => {
    // The root size is fixed and independent of the leaf default
    const keySize = strong ? 3072 : 2048
    const keys = forge.pki.rsa.generateKeyPair(keySize)
    const cert = forge.pki.createCertificate()
    cert.publicKey = keys.publicKey
    cert.serialNumber = '' + Math.floor(Math.random() * 100000 + 1)
    cert.validity.notBefore = new Date()
    cert.validity.notBefore.setFullYear(cert.validity.notBefore.getFullYear() - 1) // Create a certificate that is valid one year before, to make sure out-of-sync clocks don't reject this cert.
    cert.validity.notAfter = new Date()
    cert.validity.notAfter.setFullYear(cert.validity.notAfter.getFullYear() + 30)
    if (addThumbPrintToName) {
      commonName += '-' + forge.pki.getPublicKeyFingerprint(cert.publicKey, { encoding: 'hex' }).substring(0, 6)
    }
    if (country == null) {
      country = 'unknown'
    }
    if (organization == null) {
      organization = 'unknown'
    }
    const attrs = [
      { name: 'commonName', value: commonName },
      { name: 'organizationName', value: organization },
      { name: 'countryName', value: country }
    ]
    cert.setSubject(attrs)
    cert.setIssuer(attrs)
    // Create a root certificate
    cert.setExtensions([
      {
        name: 'basicConstraints',
        cA: true
      },
      {
        name: 'nsCertType',
        sslCA: true,
        emailCA: true,
        objCA: true
      },
      {
        name: 'subjectKeyIdentifier',
        hash: true
      }
    ])
    cert.sign(keys.privateKey, forge.md.sha384.create())

    return { cert, key: keys.privateKey }
  }

  IssueWebServerCertificate = (
    rootcert: certAndKeyType,
    addThumbPrintToName: boolean,
    commonName: string,
    country: string,
    organization: string,
    extKeyUsage,
    keySize: number = DEFAULT_MPS_CERT_KEY_SIZE
  ): any => {
    const keys = forge.pki.rsa.generateKeyPair(keySize)
    const cert = forge.pki.createCertificate()
    cert.publicKey = keys.publicKey
    cert.serialNumber = '' + Math.floor(Math.random() * 100000 + 1)
    cert.validity.notBefore = new Date()
    cert.validity.notBefore.setFullYear(cert.validity.notAfter.getFullYear() - 1) // Create a certificate that is valid one year before, to make sure out-of-sync clocks don't reject this cert.
    cert.validity.notAfter = new Date()
    cert.validity.notAfter.setFullYear(cert.validity.notAfter.getFullYear() + 30)
    if (addThumbPrintToName) {
      commonName += '-' + forge.pki.getPublicKeyFingerprint(cert.publicKey, { encoding: 'hex' }).substring(0, 6)
    }
    const attrs = [{ name: 'commonName', value: commonName }]
    if (country != null) attrs.push({ name: 'countryName', value: country })
    if (organization != null) attrs.push({ name: 'organizationName', value: organization })
    cert.setSubject(attrs)
    cert.setIssuer(rootcert.cert.subject.attributes)

    if (extKeyUsage == null) {
      extKeyUsage = { name: 'extKeyUsage', serverAuth: true }
    } else {
      extKeyUsage.name = 'extKeyUsage'
    }
    let subjectAltName = null
    if (extKeyUsage.serverAuth === true) {
      subjectAltName = {
        name: 'subjectAltName',
        altNames: [
          {
            type: 6, // URI
            value: 'http://' + commonName + '/'
          },
          {
            type: 6, // URL
            value: 'http://localhost/'
          }
        ]
      }
    }

    const extensions = [
      {
        name: 'basicConstraints',
        cA: false
      },
      {
        name: 'keyUsage',
        keyCertSign: true,
        digitalSignature: true,
        nonRepudiation: true,
        keyEncipherment: true,
        dataEncipherment: true
      },
      extKeyUsage,
      {
        name: 'nsCertType',
        client: false,
        server: true,
        email: false,
        objsign: false,
        sslCA: false,
        emailCA: false,
        objCA: false
      },
      {
        name: 'subjectKeyIdentifier'
      }
    ]
    if (subjectAltName != null) extensions.push(subjectAltName)
    cert.setExtensions(extensions)
    cert.sign(rootcert.key, forge.md.sha384.create())

    return { cert, key: keys.privateKey }
  }
}
