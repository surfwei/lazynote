import { once } from 'node:events'
import { createServer } from 'node:http'

import { expect, test } from 'vite-plus/test'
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

test('模型返回中文标签时去重，不使用模型指定的路径或改写内容', /** Verify valid Chinese tags are deduplicated without model-driven source or path changes.
 * @returns {Promise<void>} Resolves after checking the classifier returns the unique expected topics.
 */
  async () => {
    await withModelResponse('{"tags":["阅读","个人成长","阅读"]}', /** Classify a fixture note using a model response containing duplicate Chinese tags.
 * @param {string} baseURL OpenAI-compatible base URL of the temporary fixture server.
 * @returns {Promise<void>} Resolves after asserting the deduplicated tag list.
 */
      async (baseURL) => {
        /** Classifier configured against the local duplicate-Chinese-tag response fixture.
 * @type {import('../src/shared.js').Tagger} */
        const tagger = createTagger({ baseURL, apiKey: 'fixture-key', model: 'fixture-model' })
        expect(await tagger({ title: '读书笔记', content: '阅读给我新的视角。' })).toEqual(['阅读', '个人成长'])
      })
  })

test('不把英语标签或无效响应当作整理成功', /** Verify English-only tags are not accepted as a successful organize classification.
 * @returns {Promise<void>} Resolves after checking the invalid model response is rejected.
 */
  async () => {
    await withModelResponse('{"tags":["reading"]}', /** Classify a fixture note using an invalid English-only tag response.
 * @param {string} baseURL OpenAI-compatible base URL of the temporary fixture server.
 * @returns {Promise<void>} Resolves after asserting the classifier rejects the response.
 */
      async (baseURL) => {
        /** Classifier configured against the local invalid English-only-tag response fixture.
 * @type {import('../src/shared.js').Tagger} */
        const tagger = createTagger({ baseURL, apiKey: 'fixture-key', model: 'fixture-model' })
        await expect(tagger({ title: '读书笔记', content: '阅读' })).rejects.toThrow()
      })
  })
