import { once } from 'node:events'
import { createServer } from 'node:http'

import { expect, test } from 'vitest'
import { createTagger } from '../src/ai.js'

/** Serve one model response fixture and close it after the action.
 * @param {string} content Raw model message content to return inside the completion fixture.
 * @param {(baseURL: string) => Promise<void>} action Async assertions receiving the temporary OpenAI-compatible base URL.
 * @returns {Promise<void>} Resolves after the assertions finish and the model listener closes.
 */
async function withModelResponse(content, action) {
  /** Ephemeral completion endpoint serving one configured model-message fixture.
 * @type {import('node:http').Server} */
  const server = createServer(/** Wrap fixture content in an OpenAI-compatible completion response.
 * @param {import('node:http').IncomingMessage} _req Incoming classification request; unused by the response fixture.
 * @param {import('node:http').ServerResponse} res Response stream for the temporary model endpoint.
 * @returns {void} Sends the configured completion message as JSON.
 */
    (_req, res) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({
        choices: [
          {
            message: { content },
          },
        ],
      }))
    },
  )
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    await action(`http://127.0.0.1:${(/** @type {import('node:net').AddressInfo} */ (server.address())).port}/v1`)
  }
  finally {
    /** Listener-close completion controls preventing model fixtures from leaking open connections.
 * @type {PromiseWithResolvers<void>} */
    const completion = Promise.withResolvers()
    server.close(/** Settle model-fixture cleanup from the HTTP server close callback.
 * @param {Error | undefined} error Listener shutdown failure, if Node reports one.
 * @returns {void} Resolves cleanup or rejects it with the listener failure.
 */
      error => error
        ? completion.reject(error)
        : completion.resolve(),
    )
    await completion.promise
  }
}

test('中文主题与标准技术名均可写入标签，并消除重复项', /** Accept portable technical names without duplicate topic filters.
 * @returns {Promise<void>} Resolves after checking the classifier returns the unique expected topics.
 */
  async () => {
    await withModelResponse('{"tags":["前端开发","uni-app","TypeScript","uni-app"]}', /** Serve mixed-language topic tags with a duplicate technical name.
 * @param {string} baseURL OpenAI-compatible base URL of the temporary fixture server.
 * @returns {Promise<void>} Resolves after asserting the deduplicated tag list.
 */
      async (baseURL) => {
        /** Classifier configured against the local topic response fixture.
 * @type {import('../src/shared.js').Tagger} */
        const tagger = createTagger({ baseURL, apiKey: 'fixture-key', model: 'fixture-model' })
        expect(await tagger({ title: '跨端开发规范', content: '使用 uni-app 和 TypeScript 开发多端应用。' })).toEqual({
          category: null, tags: ['前端开发', 'uni-app', 'TypeScript'],
        })
      })
  })

test.each([
  '{"tags":[]}',
  '{"tags":["../secret"]}',
  '{"tags":["Vue\\u0000"]}',
  '{"tags":["✨"]}',
  '{"tags":[null]}',
  '{"tags":["abcdefghijklmnopqrstuvwxyz"]}',
  'not json',
])('无效或不安全的模型标签不得写入：%s', /** Reject unsafe model output independently of tag language.
 * @param {string} response Untrusted model message.
 * @returns {Promise<void>} Completes the adapter rejection assertion.
 */ async (response) => {
    await withModelResponse(response, /** Exercise the real HTTP parser rather than a mocked classifier.
     * @param {string} baseURL Fixture model endpoint.
     * @returns {Promise<void>} Completes classification.
     */ async (baseURL) => {
        /** Classifier under test.
         * @type {import('../src/shared.js').Tagger} */
        const tagger = createTagger({ baseURL, apiKey: 'fixture-key', model: 'fixture-model' })
        await expect(tagger({ title: 'Vue', content: '组件开发。' })).rejects.toThrow()
      })
  })
