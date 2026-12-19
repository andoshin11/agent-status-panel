import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatAddressOf, createChatReader, lastReplyOf } from '../src/chat-reply.mjs'
import { createNextSender } from '../src/next-actions.mjs'
import { offerId, offersOf } from '../src/orca-agents.mjs'

const ID = '24cd4041-94bf-4a5a-bdfc-78bfbe41bcf9'
const ADDRESS = `orca_session_id:${ID}`
const whole = '調べました。\n\n```next\n[{"label":"仕様を書く","prompt":"仕様を書いてください","reason":"調査が済んだため"}]\n```'
// What `orca worktree ps` says of an agent in an Orca chat: a pane key of its session, no pty, and
// only the start of its reply.
const chat = (extra = {}) => ({ agentType: 'claude', state: 'done', paneKey: `structured-agent-session-${ID}:leaf`, hasLivePty: null, stateStartedAt: 5, lastAssistantMessage: whole.slice(0, 10), ...extra })
const bot = (agents) => [{ path: '/Users/me/.orca/bots/compass', agents }]
const message = (role, text) => ({ kind: 'message', role, text })

test('the chat’s address and last reply come from its pane key and its history', () => {
  assert.equal(chatAddressOf(chat().paneKey), ADDRESS)
  assert.equal(chatAddressOf('tab:leaf'), null)
  assert.equal(lastReplyOf([{ kind: 'tool', name: 'Bash' }, message('assistant', whole)]), whole)
  assert.equal(lastReplyOf([message('assistant', whole), message('user', '次へ')]), null)
  assert.equal(lastReplyOf(undefined), null)
})

test('a chat’s reply is still its last one after /compact and other slash commands, as Orca sends to an idle chat', () => {
  const reply = message('assistant', whole)
  for (const after of [['/compact'], ['/compact', '/context'], ['/model opus']]) {
    assert.equal(lastReplyOf([reply, ...after.map((text) => message('user', text))]), whole, after.join(' '))
  }
  for (const after of [['/clear'], ['/compact', '/clear'], ['/Users/shin を見て'], ['/compact', '次へ']]) {
    assert.equal(lastReplyOf([reply, ...after.map((text) => message('user', text))]), null, after.join(' '))
  }
  assert.equal(lastReplyOf([message('user', '/compact')]), null)
})

test('a chat’s next steps are read whole and become buttons, and a chat beside a terminal agent has none', async () => {
  const readChatReply = async (agent) => (agent.paneKey === chat().paneKey ? whole : null)
  const [offer] = await offersOf(bot([chat()]), async () => null, undefined, undefined, undefined, undefined, { readChatReply })
  assert.equal(offer.kind, 'proposal')
  assert.equal(offer.chat, true)
  assert.equal(offer.id, offerId(chat(), 'chat'))
  assert.deepEqual(offer.suggestions.map((s) => s.label), ['仕様を書く'])
  assert.ok(offer.question.startsWith('調べました。'))
  const terminal = { agentType: 'claude', state: 'working', paneKey: 'tab:leaf', hasLivePty: true }
  assert.deepEqual(await offersOf(bot([chat(), terminal]), async () => null, undefined, undefined, undefined, undefined, { readChatReply }), [])
  assert.deepEqual(await offersOf(bot([chat(), chat({ paneKey: 'structured-agent-session-other:1' })]), async () => null, undefined, undefined, undefined, undefined, { readChatReply }), [])
  // A chat waiting on a question or a permission is answered in the chat: no buttons here.
  assert.deepEqual(await offersOf(bot([chat({ state: 'waiting', toolName: 'AskUserQuestion' })]), async () => ({ questions: [] }), undefined, undefined, undefined, undefined, { readChatReply }), [])
})

test('the reader asks agent read once per turn, and stops asking an Orca without it', async () => {
  const calls = []
  const read = createChatReader(async (args) => (calls.push(args), { state: 'done', entries: [message('assistant', whole)] }))
  assert.equal(await read(chat()), whole)
  assert.equal(await read(chat()), whole)
  assert.deepEqual(calls, [['agent', 'read', '--id', ADDRESS, '--limit', '6', '--json']])
  assert.equal(await read(chat({ stateStartedAt: 6 })), whole)
  assert.equal(calls.length, 2)

  const working = createChatReader(async () => ({ state: 'working', entries: [message('assistant', whole)] }))
  assert.equal(await working(chat()), null)

  let asked = 0
  const old = createChatReader(async () => { asked += 1; throw Object.assign(new Error('Unknown command: agent read'), { orcaCode: 'invalid_argument' }) })
  assert.equal(await old(chat()), null)
  assert.equal(await old(chat({ stateStartedAt: 7 })), null)
  assert.equal(asked, 1)
})

function setup(sendChat) {
  const context = { sent: [], notified: 0 }
  context.next = createNextSender({
    cli: 'orca',
    read: async () => bot([chat()]),
    readChatReply: async () => whole,
    terminals: async () => { throw new Error('a chat has no terminal') },
    sendChat: sendChat ?? (async (_cli, address, prompt) => context.sent.push({ address, prompt })),
    onSent: () => (context.notified += 1)
  })
  return context
}

const OFFER = offerId(chat(), 'chat')

test('pressing a chat’s button sends its prompt to the chat with agent send, once', async () => {
  const context = setup()
  assert.equal(await context.next({ offer: OFFER, index: 0 }), true)
  assert.deepEqual(context.sent, [{ address: ADDRESS, prompt: '仕様を書いてください' }])
  assert.equal(context.notified, 1)
  assert.equal(await context.next({ offer: OFFER, index: 0 }), false)
  assert.equal(context.sent.length, 1)
})

test('a refused send can be pressed again, a lost one cannot, and an Orca without agent send sends nothing', async () => {
  let fail = true
  const refused = setup(async () => { if (fail) throw Object.assign(new Error('no'), { orcaCode: 'agent_unknown' }) })
  await assert.rejects(refused.next({ offer: OFFER, index: 0 }))
  fail = false
  assert.equal(await refused.next({ offer: OFFER, index: 0 }), true)

  const lost = setup(async () => { throw Object.assign(new Error('timeout'), { orcaCode: 'runtime_timeout' }) })
  await assert.rejects(lost.next({ offer: OFFER, index: 0 }))
  assert.equal(await lost.next({ offer: OFFER, index: 0 }), false)

  const old = setup(async () => { throw Object.assign(new Error('Unknown command: agent send'), { orcaCode: 'invalid_argument' }) })
  assert.equal(await old.next({ offer: OFFER, index: 0 }), false)
})
