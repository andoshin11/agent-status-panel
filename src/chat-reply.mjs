// What an agent in an Orca chat (a bot's, or one started as a chat) last said, whole. Orca's
// `worktree ps` keeps only its first 200 or so characters, which cuts off the next block at its end.
// `orca agent read` (Orca 1.4.287 and later) gives the chat's own history by its Orca session id.

// The pane key of an agent in an Orca chat, which has no terminal: the chat's Orca session id, then its leaf.
const CHAT_PANE = 'structured-agent-session-'
const SESSION_ADDRESS = 'orca_session_id:'
const ENTRIES = '3'
// What an Orca without a command answers: an older CLI, or an older host behind a newer one.
const MISSING = new Set(['incompatible_runtime', 'method_not_found'])
// Kept per turn: a chat's reply does not change until its next turn ends.
const KEPT_MAX = 64

export function isChat(agent) {
  return typeof agent?.paneKey === 'string' && agent.paneKey.startsWith(CHAT_PANE)
}

/** The address `orca agent read` and `send` take for the chat a pane key names, or null for any other pane. */
export function chatAddressOf(paneKey) {
  if (typeof paneKey !== 'string' || !paneKey.startsWith(CHAT_PANE)) return null
  const id = paneKey.slice(CHAT_PANE.length).split(':')[0]
  return /^[0-9a-f-]{36}$/i.test(id) ? `${SESSION_ADDRESS}${id}` : null
}

/** Whether the Orca CLI does not have the command it was asked to run. */
export function lacksCommand(error) {
  return MISSING.has(error?.orcaCode) || (error?.orcaCode === 'invalid_argument' && /unknown command/i.test(error.message ?? ''))
}

/** The text of the chat's last entry when it is the agent's reply; null once anything follows it. */
export function lastReplyOf(entries) {
  const last = Array.isArray(entries) ? entries.at(-1) : null
  return last?.kind === 'message' && last.role === 'assistant' && typeof last.text === 'string' && last.text ? last.text : null
}

/**
 * @param run  runs the Orca CLI with arguments and resolves to the `result` of its JSON reply
 * @returns a function of an agent that resolves to the whole of its chat's last reply, or null
 */
export function createChatReader(run) {
  let readable = true
  const kept = new Map()
  return async function readChatReply(agent) {
    const address = chatAddressOf(agent?.paneKey)
    if (!readable || !address) return null
    const key = `${agent.paneKey}\n${agent.stateStartedAt}`
    if (kept.has(key)) return kept.get(key)
    let result
    try {
      result = await run(['agent', 'read', '--id', address, '--limit', ENTRIES, '--json'])
    } catch (error) {
      if (lacksCommand(error)) readable = false
      return null
    }
    // A turn still running has not given its reply yet, so it is read again next time.
    if (result?.state === 'working') return null
    const reply = lastReplyOf(result?.entries)
    kept.set(key, reply)
    if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value)
    return reply
  }
}
