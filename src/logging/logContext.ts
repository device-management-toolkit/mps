/*********************************************************************
 * Copyright (c) Intel Corporation 2026
 * SPDX-License-Identifier: Apache-2.0
 **********************************************************************/

import { AsyncLocalStorage } from 'node:async_hooks'

export type LogContext = Record<string, string>

// Fields stored here are added to every log line written inside logContext.run().
export const logContext = new AsyncLocalStorage<LogContext>()
