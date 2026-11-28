/**
 * A real `/v1/systemone` server on a random local port, answering however a test says.
 *
 * Real rather than a stubbed client, because what is under test is the wire: the request body a
 * decision server actually receives, the status it answers with, and what happens when it answers
 * with something that is not the protocol. A stubbed `HttpClient` would accept a request no server
 * would, and pass.
 */
import { createServer } from 'node:http'
import { NodeHttpServer } from '@effect/platform-node'
import type { Duration } from 'effect'
import { Effect, Layer } from 'effect'
import { FetchHttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/unstable/http'

export type Responder = (body: unknown) => HttpServerResponse.HttpServerResponse

/** Every request body the server received, in order. */
export const received: unknown[] = []

/**
 * The server, plus a client to reach it with. `respond` sees each decoded request body; the body is
 * also appended to `received` so a test can assert what was sent.
 */
export const systemOneServer = (respond: Responder) => {
  const app = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const body = yield* request.json
    received.push(body)
    return respond(body)
  })

  const server = app.pipe(HttpServer.serve(), Layer.provideMerge(NodeHttpServer.layer(createServer, { port: 0 })))
  return Layer.mergeAll(server, FetchHttpClient.layer)
}

/** A server that takes `delay` to answer at all — longer than any timeout a test sets. */
export const slowServer = (delay: Duration.Input) => {
  const app = Effect.sleep(delay).pipe(Effect.as(HttpServerResponse.text('late')))
  const server = app.pipe(HttpServer.serve(), Layer.provideMerge(NodeHttpServer.layer(createServer, { port: 0 })))
  return Layer.mergeAll(server, FetchHttpClient.layer)
}

/** The running server's base URL, e.g. `http://127.0.0.1:54321`. */
export const serverUrl = HttpServer.addressFormattedWith(Effect.succeed)

/** A well-formed answer giving `crud` probability `pCrud`, the shape llama-server returns. */
export const answer = (pCrud: number, model = 'test-model.gguf') =>
  HttpServerResponse.jsonUnsafe({
    answers: { refinement: { probabilities: { crud: pCrud, domain: 1 - pCrud } } },
    model,
  })
