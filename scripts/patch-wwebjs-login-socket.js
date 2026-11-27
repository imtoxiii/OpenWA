/**
 * WhatsApp Web build 2.3000.1055852612 (2026-11-23) and later send a logged-out
 * browser to /login/, where require('WAWebSocketModel') returns null. The QR is
 * already on the page, but Client.inject() waits for Socket.state until
 * authTimeoutMs and reports 'auth timeout' without ever emitting qr.
 * The connection state now lives on WAWebBackendEventBus.BackendEventBus.
 * Older builds have no such module, so each site falls back to Socket.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('./atomic-write');

const DEFAULT_WWJS = path.join(__dirname, '..', 'node_modules', 'whatsapp-web.js');

function stateExpr(marker) {
  return `(() => {
                        try {
                            const fromBus = window.require('WAWebBackendEventBus')?.BackendEventBus?.socketState;
                            if (fromBus) return fromBus;
                        } catch (error) {}
                        return window.require('WAWebSocketModel')?.Socket?.state;
                    })() /* ${marker} */`;
}

const REPLACEMENTS = [
  [
    `                    const state =
                        window.require?.('WAWebSocketModel')?.Socket?.state;`,
    `                    const state = ${stateExpr('auth-wait')};`,
  ],
  [
    `                    const state =
                        window.require('WAWebSocketModel').Socket.state;`,
    `                    const state = ${stateExpr('pairing-poll')};`,
  ],
  [
    `                        window
                            .require('WAWebSocketModel')
                            .Socket.on('change:hasSynced', () => {
                                window
                                    .require('WAWebConnModel')
                                    .Conn.off('change:ref', onRefChange);
                            });`,
    `                        const qrBus = (() => {
                            try {
                                return window.require('WAWebBackendEventBus')?.BackendEventBus || null;
                            } catch (error) {
                                return null;
                            }
                        })();
                        if (qrBus) {
                            qrBus.on('open_socket_stream', () => {
                                window.require('WAWebConnModel').Conn.off('change:ref', onRefChange);
                            });
                        } else {
                            window.require('WAWebSocketModel').Socket.on('change:hasSynced', () => {
                                window.require('WAWebConnModel').Conn.off('change:ref', onRefChange);
                            });
                        }`,
  ],
  [
    `                const Socket = window.require('WAWebSocketModel').Socket;
                const Cmd = window.require('WAWebCmd').Cmd;

                const listeners = [
                    [
                        Socket,
                        'change:state',
                        (_AppState, state) => {
                            window.onAuthAppStateChangedEvent(state);
                        },
                    ],
                    [
                        Socket,
                        'change:hasSynced',
                        () => {
                            window.onAppStateHasSyncedEvent();
                        },
                    ],`,
    `                const eventBus = (() => {
                    try {
                        return window.require('WAWebBackendEventBus')?.BackendEventBus || null;
                    } catch (error) {
                        return null;
                    }
                })();
                const legacySocket = (() => {
                    try {
                        return window.require('WAWebSocketModel')?.Socket || null;
                    } catch (error) {
                        return null;
                    }
                })();
                const Socket =
                    window.location.pathname.startsWith('/login') && eventBus ? eventBus : legacySocket;
                if (Socket === eventBus) Socket.hasSynced = Socket.isMainStreamReadyMd;
                const Cmd = window.require('WAWebCmd').Cmd;

                const listeners = [
                    ...(Socket === eventBus
                        ? [
                              [
                                  Socket,
                                  'set_socket_state',
                                  (state) => {
                                      window.onAuthAppStateChangedEvent(state);
                                  },
                              ],
                              [
                                  Socket,
                                  'open_socket_stream',
                                  () => {
                                      window.onAppStateHasSyncedEvent();
                                  },
                              ],
                          ]
                        : [
                              [
                                  Socket,
                                  'change:state',
                                  (_AppState, state) => {
                                      window.onAuthAppStateChangedEvent(state);
                                  },
                              ],
                              [
                                  Socket,
                                  'change:hasSynced',
                                  () => {
                                      window.onAppStateHasSyncedEvent();
                                  },
                              ],
                          ]),`,
  ],
  [
    `            return window.require('WAWebSocketModel').Socket.logout();`,
    `            try {
                const bus = window.require('WAWebBackendEventBus')?.BackendEventBus;
                if (typeof bus?.triggerLogout === 'function') return bus.triggerLogout();
            } catch (error) {}
            return window.require('WAWebSocketModel')?.Socket.logout();`,
  ],
  [
    `            return window.require('WAWebSocketModel').Socket.state ?? null;`,
    `            try {
                const fromBus = window.require('WAWebBackendEventBus')?.BackendEventBus?.socketState;
                if (fromBus) return fromBus;
            } catch (error) {}
            return window.require('WAWebSocketModel')?.Socket?.state ?? null;`,
  ],
  [
    `            window.require('WAWebSocketModel').Socket.reconnect();`,
    `            try {
                const bus = window.require('WAWebBackendEventBus')?.BackendEventBus;
                if (typeof bus?.triggerReconnectSocket === 'function') {
                    bus.triggerReconnectSocket();
                    return;
                }
            } catch (error) {}
            window.require('WAWebSocketModel')?.Socket.reconnect();`,
  ],
];

function occurrences(source, needle) {
  return source.split(needle).length - 1;
}

function isPatched(source) {
  return REPLACEMENTS.every(([before, after]) => occurrences(source, before) === 0 && occurrences(source, after) === 1);
}

function applyPatch(wwjsDir = DEFAULT_WWJS) {
  const file = path.join(wwjsDir, 'src', 'Client.js');
  let source = fs.readFileSync(file, 'utf8');
  if (isPatched(source)) return { skipped: true };
  if (!REPLACEMENTS.every(([before, after]) => occurrences(source, before) === 1 && occurrences(source, after) === 0)) {
    throw new Error('unsupported Client.js shape; recheck the WhatsApp Web login-socket compatibility patch');
  }
  for (const [before, after] of REPLACEMENTS) source = source.replace(before, after);
  writeFileAtomic(file, source);
  return { skipped: false };
}

function isApplied(wwjsDir = DEFAULT_WWJS) {
  try {
    return isPatched(fs.readFileSync(path.join(wwjsDir, 'src', 'Client.js'), 'utf8'));
  } catch {
    return true;
  }
}

if (require.main === module) {
  try {
    const { skipped } = applyPatch();
    console.log(`patch-wwebjs-login-socket: ${skipped ? 'already applied' : 'login socket updated'}`);
  } catch (error) {
    console.error(`patch-wwebjs-login-socket: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { applyPatch, isApplied, REPLACEMENTS };
