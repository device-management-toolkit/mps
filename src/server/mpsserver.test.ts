/*********************************************************************
 * Copyright (c) Intel Corporation 2022
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { vi, type MockInstance } from 'vitest'
import { type certificatesType } from '../models/Config.js'
import { devices, MPSServer } from './mpsserver.js'
import { type ISecretManagerService } from '../interfaces/ISecretManagerService.js'
import { type Device } from '../models/models.js'
import { type IDeviceTable } from '../interfaces/IDeviceTable.js'
import { type IDB } from '../interfaces/IDb.js'
import { Environment } from '../utils/Environment.js'
import { logger, messages } from '../logging/index.js'
import APFProcessor from '../amt/APFProcessor.js'
let certs: certificatesType
let db: IDB
let devicesMock: IDeviceTable
let secrets: ISecretManagerService
let mps: MPSServer

describe('MPS Server', function () {
  let deviceSpy: MockInstance
  let deviceUpdateSpy: MockInstance
  let processCommandSpy: MockInstance
  let getSecretSpy: MockInstance
  let getCredsSpy: MockInstance
  let sendUserAuthSpy: MockInstance
  let sendUserAuthFailSpy: MockInstance
  let socket
  let testDevice: Device
  beforeEach(async function () {
    vi.setConfig({ testTimeout: 60000 })
    testDevice = { mpsusername: 'admin' } as any
    devicesMock = {
      get: async () => [] as Device[],
      getCount: async () => 0,
      getDistinctTags: async () => ['tag'],
      getById: async (guid) => testDevice,
      getByTags: async (tags) => [testDevice] as Device[],
      getByFriendlyName: async (hostname) => [testDevice] as Device[],
      getByHostname: async (hostname) => [testDevice] as Device[],
      getConnectedDevices: async (tenantId?) => 0,
      clearInstanceStatus: async () => true,
      delete: async (guid) => true,
      insert: async (device) => device,
      update: async () => testDevice,
      updatePowerState: async () => true
    }

    db = {
      devices: devicesMock,
      query: async (text, params): Promise<any> => {}
    }
    secrets = {
      getSecretFromKey: async (path: string, key: string) => 'P@ssw0rd',
      getSecretAtPath: async (path: string) => ({}) as any,
      getAMTCredentials: async (path: string) => ['admin', 'P@ssw0rd'],
      getMPSCerts: async () => ({}) as any,
      writeSecretWithObject: async (path: string, data: any) => false,
      health: async () => ({}),
      deleteSecretAtPath: async (path: string) => {}
    }
    certs = {
      mps_tls_config: {} as any,
      web_tls_config: {} as any
    }
    deviceSpy = vi.spyOn(devicesMock, 'getById')
    deviceUpdateSpy = vi.spyOn(devicesMock, 'update')
    getSecretSpy = vi.spyOn(secrets, 'getSecretFromKey')
    getCredsSpy = vi.spyOn(secrets, 'getAMTCredentials')
    sendUserAuthSpy = vi.spyOn(APFProcessor, 'SendUserAuthSuccess').mockReturnValue(null)
    sendUserAuthFailSpy = vi.spyOn(APFProcessor, 'SendUserAuthFail').mockReturnValue(null)
    processCommandSpy = vi.spyOn(APFProcessor, 'processCommand').mockResolvedValue(0)
    socket = {
      tag: { SystemId: '123', id: 'ABC123XYZ', nodeid: '123' },
      end: vi.fn(),
      write: vi.fn(),
      setEncoding: vi.fn(),
      setTimeout: vi.fn(),
      on: vi.fn(),
      addListener: vi.fn(),
      getPeerCertificate: vi.fn(),
      getCertificate: vi.fn().mockReturnValue({ bits: 3072 }),
      getProtocol: vi.fn().mockReturnValue('TLSv1.2'),
      getCipher: vi.fn().mockReturnValue({ name: 'AES128-GCM-SHA256' }),
      remoteAddress: '192.0.2.1',
      remotePort: 12345
    } as any
    delete devices['123']
    mps = new MPSServer(certs, db, secrets)
  })
  it('should initialize', () => {
    expect(mps.certs).toBeDefined()
    expect(mps.secrets).toBeDefined()
    expect(mps.db).toBeDefined()
    expect(mps.server).toBeDefined()
    expect(mps.events).toBeDefined()
    expect(true).toBeTruthy()
  })
  it('should listen on configured port', () => {
    const listenSpy = vi.spyOn(mps.server, 'listen').mockReturnValue(null)
    Environment.Config = { port: 3000 } as any
    mps.listen()
    expect(listenSpy).toHaveBeenCalledWith(3000, mps.listeningListener)
  })
  it('should log what port the server is listening on', () => {
    const infoSpy = vi.spyOn(logger, 'info')
    Environment.Config = { common_name: 'localhost', port: 3000 } as any
    mps.listeningListener()
    expect(infoSpy).toHaveBeenCalledWith('Intel(R) AMT server running on localhost:3000.')
  })
  it('should handle onAPFDisconnected', async () => {
    const deviceDisconnectSpy = vi.spyOn(mps, 'handleDeviceDisconnect')
    const emitSpy = vi.spyOn(mps.events, 'emit')
    devices['123'] = { ciraSocket: { tag: { id: 'ABC123XYZ', nodeid: '123' } } } as any
    await mps.onAPFDisconnected('123')
    expect(devices['123']).toBeUndefined()
    expect(deviceDisconnectSpy).toHaveBeenCalledWith('123')
    expect(emitSpy).toHaveBeenCalledWith('disconnected', '123')
  })
  it('should handle onAPFKeepAliveRequest', async () => {
    Environment.Config = { cira_last_seen: true } as any
    const lastSeenUpdateSpy = vi.spyOn(mps, 'handleLastSeenUpdate')
    devices['123'] = { ciraSocket: { tag: { id: 'ABC123XYZ', nodeid: '123' } } } as any
    await mps.onAPFKeepAliveRequest('123')
    expect(lastSeenUpdateSpy).toHaveBeenCalledWith('123')
  })
  it('should offer the device to the power state refresher on keepalive', async () => {
    const refreshSpy = vi.spyOn(mps.powerStateRefresher, 'maybeRefresh').mockResolvedValue(true)
    devices['123'] = { ciraSocket: { tag: { id: 'ABC123XYZ', nodeid: '123' } } } as any
    await mps.onAPFKeepAliveRequest('123')
    expect(refreshSpy).toHaveBeenCalledWith('123', devices['123'])
  })
  it('should still update last seen when the power state refresh throws', async () => {
    Environment.Config = { cira_last_seen: true } as any
    const lastSeenUpdateSpy = vi.spyOn(mps, 'handleLastSeenUpdate')
    vi.spyOn(mps.powerStateRefresher, 'maybeRefresh').mockRejectedValue(new Error('refresh blew up'))
    devices['123'] = { ciraSocket: { tag: { id: 'ABC123XYZ', nodeid: '123' } } } as any
    await mps.onAPFKeepAliveRequest('123')
    expect(lastSeenUpdateSpy).toHaveBeenCalledWith('123')
  })
  it('should skip the last seen update but still offer the device to the refresher when cira_last_seen is off', async () => {
    Environment.Config = { cira_last_seen: false } as any
    const lastSeenUpdateSpy = vi.spyOn(mps, 'handleLastSeenUpdate')
    const refreshSpy = vi.spyOn(mps.powerStateRefresher, 'maybeRefresh').mockResolvedValue(true)
    devices['123'] = { ciraSocket: { tag: { id: 'ABC123XYZ', nodeid: '123' } } } as any
    await mps.onAPFKeepAliveRequest('123')
    expect(lastSeenUpdateSpy).not.toHaveBeenCalled()
    expect(refreshSpy).toHaveBeenCalledWith('123', devices['123'])
  })
  it('should drop refresher state when a device disconnects', async () => {
    const onDisconnectSpy = vi.spyOn(mps.powerStateRefresher, 'onDisconnect')
    devices['123'] = { ciraSocket: { tag: { id: 'ABC123XYZ', nodeid: '123' } } } as any
    await mps.handleDeviceDisconnect('123')
    expect(onDisconnectSpy).toHaveBeenCalledWith('123')
  })
  it('should allow device to connect if exists in db', async () => {
    await mps.onAPFProtocolVersion(socket)
    expect(deviceSpy).toHaveBeenCalledWith('123')
  })
  it('should not allow device to connect if exists in db', async () => {
    deviceSpy = vi.spyOn(devicesMock, 'getById').mockResolvedValue(null)
    const endSpy = vi.spyOn(socket, 'end')
    await mps.onAPFProtocolVersion(socket)
    expect(deviceSpy).toHaveBeenCalledWith('123')
    expect(endSpy).toHaveBeenCalled()
  })
  it('should turn the device away instead of throwing when the device lookup fails', async () => {
    deviceSpy = vi.spyOn(devicesMock, 'getById').mockRejectedValue(new Error('db is down'))
    const errorSpy = vi.spyOn(logger, 'error')
    const endSpy = vi.spyOn(socket, 'end')
    await expect(mps.onAPFProtocolVersion(socket)).resolves.toBeUndefined()
    expect(errorSpy).toHaveBeenCalled()
    expect(endSpy).toHaveBeenCalled()
  })
  it('should verify user auth when valid', async () => {
    const deviceConnectSpy = vi.spyOn(mps, 'handleDeviceConnect').mockResolvedValue(null)
    await mps.onVerifyUserAuth(socket, 'admin', 'P@ssw0rd')
    expect(deviceSpy).toHaveBeenCalledWith('123')
    expect(getSecretSpy).toHaveBeenCalledWith('devices/123', 'MPS_PASSWORD')
    expect(getCredsSpy).toHaveBeenCalledWith('123', testDevice.tenantId)
    expect(devices['123']).toBeDefined()
    expect(deviceConnectSpy).toHaveBeenCalledWith('123')
    expect(sendUserAuthSpy).toHaveBeenCalledWith(socket)
  })
  it('should read the device secrets from the tenant-scoped path on CIRA auth', async () => {
    Environment.Config = { ...Environment.Config, secrets_tenant_partition: true } as any
    testDevice.tenantId = 'tenant-a'
    vi.spyOn(mps, 'handleDeviceConnect').mockResolvedValue(null)
    await mps.onVerifyUserAuth(socket, 'admin', 'P@ssw0rd')
    expect(getSecretSpy).toHaveBeenCalledWith('tenants/tenant-a/devices/123', 'MPS_PASSWORD')
    expect(getCredsSpy).toHaveBeenCalledWith('123', 'tenant-a')
    expect(devices['123'].tenantId).toBe('tenant-a')
  })
  it('should delete old device connection if a new connection request comes from same device', async () => {
    const deviceConnectSpy = vi.spyOn(mps, 'handleDeviceConnect')
    const deviceDisconnectSpy = vi.spyOn(mps, 'handleDeviceDisconnect')
    devices['123'] = { ciraSocket: { tag: { SystemId: '123', id: 'MNO123XYZ', nodeid: '123' }, end: vi.fn() } } as any
    await mps.onVerifyUserAuth(socket, 'admin', 'P@ssw0rd')
    expect(deviceSpy).toHaveBeenCalledWith('123')
    expect(getSecretSpy).toHaveBeenCalledWith('devices/123', 'MPS_PASSWORD')
    expect(deviceDisconnectSpy).toHaveBeenCalledWith('123')
    expect(getCredsSpy).toHaveBeenCalledWith('123', testDevice.tenantId)
    expect(devices['123']).toBeDefined()
    expect(devices['123'].ciraSocket.tag.id).toEqual('ABC123XYZ')
    expect(deviceConnectSpy).toHaveBeenCalledWith('123')
    expect(sendUserAuthSpy).toHaveBeenCalledWith(socket)
  })
  it('should update last seen update', async () => {
    const debugSpy = vi.spyOn(logger, 'debug')
    testDevice = {} as any
    Environment.Config = { instance_name: 'mpsInstance' } as any
    devices['123'] = { ciraSocket: { tag: { SystemId: '123', id: 'MNO123XYZ', nodeid: '123' }, end: vi.fn() } } as any
    await mps.handleLastSeenUpdate('123')
    expect(deviceSpy).toHaveBeenCalledWith('123')
    expect(deviceUpdateSpy).toHaveBeenCalledWith({
      connectionStatus: true,
      mpsInstance: 'mpsInstance',
      lastSeen: testDevice.lastSeen
    })
    expect(debugSpy).toHaveBeenCalledWith('Device last seen status updated in db : 123')
  })
  it('should NOT verify user auth when NOT valid', async () => {
    const deviceConnectSpy = vi.spyOn(mps, 'handleDeviceConnect').mockResolvedValue(null)
    await mps.onVerifyUserAuth(socket, 'admin', 'WrongP@ssw0rd')
    expect(deviceSpy).toHaveBeenCalled()
    expect(getSecretSpy).toHaveBeenCalled()
    expect(getCredsSpy).not.toHaveBeenCalled()
    expect(devices['123']).toBeUndefined()
    expect(deviceConnectSpy).not.toHaveBeenCalled()
    expect(sendUserAuthFailSpy).toHaveBeenCalledWith(socket)
  })
  it('should NOT verify user auth valid but vault call fails', async () => {
    const deviceConnectSpy = vi.spyOn(mps, 'handleDeviceConnect').mockResolvedValue(null)
    getCredsSpy.mockRejectedValue(new Error('unknown'))
    await mps.onVerifyUserAuth(socket, 'admin', 'P@ssw0rd')
    expect(deviceSpy).toHaveBeenCalled()
    expect(getSecretSpy).toHaveBeenCalled()
    expect(getCredsSpy).toHaveBeenCalledWith('123', testDevice.tenantId)
    expect(devices['123']).toBeUndefined()
    expect(deviceConnectSpy).not.toHaveBeenCalledWith('123')
    expect(sendUserAuthFailSpy).toHaveBeenCalledWith(socket)
  })
  it('should connect with TLS', () => {
    const addHandlersSpy = vi.spyOn(mps, 'addHandlers').mockReturnValue(null)
    const infoSpy = vi.spyOn(logger, 'info')
    mps.serverKeySize = 3072
    delete socket.tag
    mps.onTLSConnection(socket)
    expect(socket.tag).toBeDefined()
    expect(addHandlersSpy).toHaveBeenCalledWith(socket)
    expect(infoSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        'device=192.0.2.1:12345, server certificate=3072-bit, protocol=TLSv1.2, cipher=AES128-GCM-SHA256'
      )
    )
  })
  it('should warn with the TLS alert details on handshake failure', () => {
    const warnSpy = vi.spyOn(logger, 'warn')
    const error = Object.assign(new Error('ssl alert number 42'), {
      code: 'ERR_SSL_SSLV3_ALERT_BAD_CERTIFICATE',
      reason: 'sslv3 alert bad certificate'
    })
    mps.server.emit('tlsClientError', error, socket)
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('code=ERR_SSL_SSLV3_ALERT_BAD_CERTIFICATE'))
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('ssl alert number 42'))
  })
  it('should log the alert code and server key size when a device rejects the TLS handshake', () => {
    const warnSpy = vi.spyOn(logger, 'warn')
    mps.serverKeySize = 3072
    const err = Object.assign(new Error('tlsv1 alert handshake failure'), {
      code: 'ERR_SSL_TLSV1_ALERT_HANDSHAKE_FAILURE',
      reason: 'tlsv1 alert handshake failure'
    })
    mps.onTLSClientError(err, socket)
    expect(warnSpy).toHaveBeenCalledWith(
      `${messages.MPS_CIRA_TLS_HANDSHAKE_FAILED}: device=192.0.2.1:12345, code=ERR_SSL_TLSV1_ALERT_HANDSHAKE_FAILURE, reason=tlsv1 alert handshake failure, server certificate=3072-bit`
    )
  })
  it('should report unknown values when the TLS error has no code and the key size is unreadable', () => {
    const warnSpy = vi.spyOn(logger, 'warn')
    mps.onTLSClientError(new Error('socket hang up'), socket)
    expect(warnSpy).toHaveBeenCalledWith(
      `${messages.MPS_CIRA_TLS_HANDSHAKE_FAILED}: device=192.0.2.1:12345, code=unknown, reason=socket hang up, server certificate=unknown-bit`
    )
  })
  it('should log a bare TCP reset at debug, with an unknown address, instead of warning', () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockClear()
    const debugSpy = vi.spyOn(logger, 'debug')
    const closedSocket = { remoteAddress: undefined, remotePort: undefined } as any
    const err = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    mps.onTLSClientError(err, closedSocket)
    expect(debugSpy).toHaveBeenCalledWith(
      `${messages.MPS_CIRA_TLS_HANDSHAKE_FAILED}: device=unknown:unknown, code=ECONNRESET, reason=read ECONNRESET, server certificate=unknown-bit`
    )
    expect(warnSpy).not.toHaveBeenCalled()
  })
  it('should handle tlsClientError events on the CIRA server', () => {
    expect(mps.server.listeners('tlsClientError')).toContain(mps.onTLSClientError)
  })
  it('should add handlers', () => {
    const setEncodingSpy = vi.spyOn(socket, 'setEncoding')
    const setTimeoutSpy = vi.spyOn(socket, 'setTimeout')
    const onSpy = vi.spyOn(socket, 'on')
    const addListenerSpy = vi.spyOn(socket, 'addListener')
    mps.addHandlers(socket)
    expect(setEncodingSpy).toHaveBeenCalled()
    expect(setTimeoutSpy).toHaveBeenCalled()
    expect(onSpy).toHaveBeenCalled()
    expect(addListenerSpy).toHaveBeenCalledTimes(3)
  })
  it('should disconnect on timeout', async () => {
    const endSpy = vi.spyOn(socket, 'end')
    const deviceDisconnectSpy = vi.spyOn(mps, 'handleDeviceDisconnect')
    devices['123'] = { ciraSocket: { tag: { id: 'ABC123XYZ', nodeid: '123' } } } as any
    await mps.onTimeout(socket)
    expect(endSpy).toHaveBeenCalled()
    expect(deviceDisconnectSpy).toHaveBeenCalledWith('123')
    expect(devices['123']).toBeUndefined()
  })
  it('should NOT disconnect on timeout if socketids dont match', async () => {
    const endSpy = vi.spyOn(socket, 'end')
    const deviceDisconnectSpy = vi.spyOn(mps, 'handleDeviceDisconnect')
    devices['123'] = { ciraSocket: { tag: { id: 'Mno123XYZ', nodeid: '123' } } } as any
    await mps.onTimeout(socket)
    expect(endSpy).toHaveBeenCalled()
    expect(deviceDisconnectSpy).not.toHaveBeenCalledWith('123')
    expect(devices['123']).toBeDefined()
  })
  it('should do nothing data when not much is received', async () => {
    const endSpy = vi.spyOn(socket, 'end')
    socket.tag.accumulator = ''
    socket.tag.first = true
    await mps.onDataReceived(socket, 'A')
    expect(endSpy).not.toHaveBeenCalled()
    expect(processCommandSpy).not.toHaveBeenCalled()
  })
  it('should NOT process data when HTTP request received', async () => {
    const endSpy = vi.spyOn(socket, 'end')
    socket.tag.accumulator = ''
    socket.tag.first = true
    await mps.onDataReceived(socket, 'GET')
    expect(endSpy).toHaveBeenCalled()
    expect(processCommandSpy).not.toHaveBeenCalled()
  })
  it('should process data when data received', async () => {
    const endSpy = vi.spyOn(socket, 'end')
    socket.tag.accumulator = ''
    socket.tag.first = true
    await mps.onDataReceived(socket, 'data')
    expect(processCommandSpy).toHaveBeenCalledWith(socket)
    expect(endSpy).not.toHaveBeenCalled()
  })
  it('should continue process data when data received ', async () => {
    const length = 9
    let callCount = 0
    processCommandSpy = vi.spyOn(APFProcessor, 'processCommand').mockImplementation(async () => {
      if (callCount === 0) {
        callCount++
        return length
      }
      return 0
    })
    const endSpy = vi.spyOn(socket, 'end')
    socket.tag.accumulator = ''
    socket.tag.first = true
    await mps.onDataReceived(socket, 'datadata')
    expect(processCommandSpy).toHaveBeenCalledWith(socket)
    expect(socket.tag.accumulator).toBe('')
    expect(endSpy).not.toHaveBeenCalled()
  })
  it('should end connection when unknown command', async () => {
    processCommandSpy = vi.spyOn(APFProcessor, 'processCommand').mockResolvedValue(-1)
    const endSpy = vi.spyOn(socket, 'end')
    socket.tag.accumulator = ''
    socket.tag.first = true
    await mps.onDataReceived(socket, 'data')
    expect(processCommandSpy).toHaveBeenCalledWith(socket)
    expect(endSpy).toHaveBeenCalled()
  })
  it('should disconnect on close', async () => {
    const deviceDisconnectSpy = vi.spyOn(mps, 'handleDeviceDisconnect')
    devices['123'] = { ciraSocket: { tag: { id: 'ABC123XYZ', nodeid: '123' } } } as any
    await mps.onClose(socket)
    expect(deviceDisconnectSpy).toHaveBeenCalledWith('123')
  })
  it('should NOT disconnect on close if socketids dont match', async () => {
    const deviceDisconnectSpy = vi.spyOn(mps, 'handleDeviceDisconnect')
    devices['123'] = { ciraSocket: { tag: { id: 'OAMCT123MNO', nodeid: '123' } } } as any
    await mps.onClose(socket)
    expect(deviceDisconnectSpy).not.toHaveBeenCalledWith('123')
    expect(devices['123']).toBeDefined()
  })
  it('should NOT log on error when ECONNRESET', () => {
    const errorLogSpy = vi.spyOn(logger, 'error')
    mps.onError(socket, { code: 'ECONNRESET' } as any)
    expect(errorLogSpy).not.toHaveBeenCalled()
  })
  it('should log on error when other error', () => {
    const errorLogSpy = vi.spyOn(logger, 'error')
    mps.onError(socket, { code: 'COOL ERROR' } as any)
    expect(errorLogSpy).toHaveBeenCalled()
  })
  it('should handle device disconnect', async () => {
    const emitSpy = vi.spyOn(mps.events, 'emit')
    devices['123'] = { device: 'a device' } as any
    await mps.handleDeviceDisconnect('123')
    expect(devices['123']).toBeUndefined()
    expect(deviceSpy).toHaveBeenCalledWith('123')
    const roughDateTest = new Date()
    expect(testDevice.lastDisconnected.getDay()).toBe(roughDateTest.getDay())
    expect(testDevice.lastDisconnected.getMonth()).toBe(roughDateTest.getMonth())
    expect(testDevice.lastDisconnected.getFullYear()).toBe(roughDateTest.getFullYear())
    expect(deviceUpdateSpy).toHaveBeenCalledWith({
      connectionStatus: false,
      mpsInstance: null,
      mpsusername: 'admin',
      lastDisconnected: testDevice.lastDisconnected
    })
    expect(emitSpy).toHaveBeenCalledWith('disconnected', '123')
  })
  it('should handle device connect', async () => {
    devices['123'] = { device: 'a device' } as any
    Environment.Config = { instance_name: 'mpsInstance' } as any
    await mps.handleDeviceConnect('123')
    const roughDateTest = new Date()
    expect(testDevice.lastConnected.getDay()).toBe(roughDateTest.getDay())
    expect(testDevice.lastConnected.getMonth()).toBe(roughDateTest.getMonth())
    expect(testDevice.lastConnected.getFullYear()).toBe(roughDateTest.getFullYear())
    expect(deviceUpdateSpy).toHaveBeenCalledWith({
      connectionStatus: true,
      mpsInstance: 'mpsInstance',
      mpsusername: 'admin',
      lastConnected: testDevice.lastConnected
    })
  })
})
