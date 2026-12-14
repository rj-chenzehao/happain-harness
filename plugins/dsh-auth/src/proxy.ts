import { request, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Session } from './auth.js'
import { internalHeader, type UserHost } from './users.js'

function headers(req: IncomingMessage, host: UserHost, upgrade = false): OutgoingHttpHeaders {
  const result = { ...req.headers }
  const hopHeaders = req.headers.connection?.toLowerCase().split(',').map(item => item.trim()) ?? []
  for (const name of [...hopHeaders, 'connection', 'keep-alive', 'proxy-authorization', 'proxy-authenticate', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'cookie', 'authorization', 'forwarded']) delete result[name]
  result.host = '127.0.0.1:' + host.port
  if (result.origin) result.origin = 'http://' + result.host
  result[internalHeader] = host.secret
  if (upgrade) {
    result.connection = 'Upgrade'
    result.upgrade = 'websocket'
  }
  return result
}

/** Stream HTTP and SSE through the session lease without buffering. */
export async function proxyHttp(req: IncomingMessage, res: ServerResponse, url: URL, host: UserHost, session: Session): Promise<void> {
  await new Promise<void>((done, fail) => {
    const outgoing = request({ hostname: '127.0.0.1', port: host.port, method: req.method, path: url.pathname + url.search,
      headers: headers(req, host), signal: session.abort.signal }, upstream => {
      const replyHeaders = { ...upstream.headers }
      delete replyHeaders['set-cookie']
      delete replyHeaders.connection
      delete replyHeaders['transfer-encoding']
      res.writeHead(upstream.statusCode ?? 502, replyHeaders)
      res.flushHeaders()
      void pipeline(upstream, res).then(done, fail)
    })
    outgoing.once('error', fail)
    const close = () => outgoing.destroy()
    res.once('close', close)
    req.once('error', close)
    res.once('finish', () => res.off('close', close))
    req.pipe(outgoing)
  })
}

/** Finish a denied upgrade without establishing WebSocket state. */
export function rejectUpgrade(socket: Duplex, status: 401 | 403 | 503): void {
  const reason = { 401: 'Unauthorized', 403: 'Forbidden', 503: 'Service Unavailable' }[status]
  socket.end('HTTP/1.1 ' + status + ' ' + reason + '\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n')
}

/** Relay a WebSocket handshake and tie both sockets to the browser session. */
export function proxyUpgrade(req: IncomingMessage, client: Duplex, head: Buffer, host: UserHost, session: Session): void {
  const upstream = request({ hostname: '127.0.0.1', port: host.port, path: req.url,
    headers: headers(req, host, true), signal: session.abort.signal })
  const abort = () => client.destroy()
  session.abort.signal.addEventListener('abort', abort, { once: true })
  client.once('close', () => {
    session.abort.signal.removeEventListener('abort', abort)
    upstream.destroy()
  })
  upstream.once('error', () => client.destroy())
  upstream.once('response', response => {
    response.resume()
    rejectUpgrade(client, response.statusCode === 403 ? 403 : 503)
  })
  upstream.once('upgrade', (response, socket, initial) => {
    socket.on('error', () => client.destroy())
    socket.once('close', () => client.destroy())
    client.once('close', () => socket.destroy())
    const fields: string[] = []
    for (let index = 0; index < response.rawHeaders.length; index += 2) {
      const key = response.rawHeaders[index]
      if (key.toLowerCase() !== 'set-cookie') fields.push(key + ': ' + response.rawHeaders[index + 1])
    }
    client.write(['HTTP/1.1 101 Switching Protocols', ...fields, '', ''].join('\r\n'))
    if (initial.length) client.write(initial)
    if (head.length) socket.write(head)
    client.pipe(socket).pipe(client)
  })
  upstream.end()
}
