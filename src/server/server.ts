import type {IncomingMessage, ServerResponse} from 'node:http'
import {context, reddit, redis, type TaskResponse} from '@devvit/web/server'
import type {T3, TriggerResponse, UiResponse} from '@devvit/web/shared'
import {
  type CommunityJoinStatus,
  Endpoint,
  type Mode,
  type NextPost,
  type Player,
  type RunRef,
  resultShareText,
  type ShareResponse,
  utcDate,
} from '../shared/api.ts'
import {MAX_LOG_LENGTH} from '../shared/replay.ts'
import {TRAP_NAMES, type TrapKind} from '../shared/traps.ts'
import {
  abandonRun,
  beginRun,
  finishRun,
  getPreview,
  getRunResult,
  getToday,
  getTrapBoard,
  placeTrap,
  RunError,
} from './db.ts'
import {createDailyPost, getDailyPost} from './posts.ts'

export async function onReq(
  req: IncomingMessage,
  rsp: ServerResponse,
): Promise<void> {
  try {
    await route(req, rsp)
  } catch (error) {
    if (rsp.headersSent) return
    if (error instanceof RunError) {
      writeJson(rsp, {error: error.message}, error.status)
    } else {
      console.error('Ghost Run request failed', {
        method: req.method,
        url: req.url,
        error,
      })
      writeJson(rsp, {error: 'Ghost Run is temporarily unavailable.'}, 500)
    }
  }
}

async function route(req: IncomingMessage, rsp: ServerResponse): Promise<void> {
  const path = req.url?.split('?', 1)[0]
  switch (`${req.method} ${path}`) {
    case `GET ${Endpoint.Preview}`:
      return writeJson(rsp, await getPreview(requirePost(), context.userId))
    case `GET ${Endpoint.Today}`:
      return writeJson(
        rsp,
        await getToday(requirePost(), await currentPlayer()),
      )
    case `POST ${Endpoint.Start}`: {
      const postId = requirePost()
      const player = await requirePlayer()
      const {mode} = await readInput(req)
      return writeJson(rsp, await beginRun(postId, player, readMode(mode)))
    }
    case `POST ${Endpoint.Finish}`: {
      const postId = requirePost()
      const player = await requirePlayer()
      const input = await readInput(req)
      if (typeof input.log !== 'string' || input.log.length > MAX_LOG_LENGTH) {
        throw new RunError(400, 'Invalid route log.')
      }
      return writeJson(
        rsp,
        await finishRun(postId, player, {...readRunRef(input), log: input.log}),
      )
    }
    case `GET ${Endpoint.Traps}`: {
      const postId = requirePost()
      const player = await requirePlayer()
      return writeJson(rsp, await getTrapBoard(postId, player.id))
    }
    case `POST ${Endpoint.Traps}`: {
      const postId = requirePost()
      const player = await requirePlayer()
      const {kind, cells, direction} = await readInput(req)
      if (
        typeof kind !== 'string' ||
        !Object.hasOwn(TRAP_NAMES, kind) ||
        !Array.isArray(cells) ||
        cells.length > 2 ||
        !cells.every(cell => typeof cell === 'number') ||
        (direction !== undefined && typeof direction !== 'number')
      )
        throw new RunError(400, 'Invalid trap placement.')
      return writeJson(
        rsp,
        await placeTrap(postId, player, {
          kind: kind as TrapKind,
          cells,
          direction,
        }),
      )
    }
    case `POST ${Endpoint.Leave}`: {
      const postId = requirePost()
      const player = await requirePlayer()
      await abandonRun(postId, player.id, readRunRef(await readInput(req)))
      return writeJson(rsp, {})
    }
    case `POST ${Endpoint.Share}`: {
      const postId = requirePost()
      const player = await requirePlayer()
      const input = readRunRef(await readInput(req))
      return writeJson(rsp, await shareResult(postId, player, input))
    }
    case `GET ${Endpoint.CommunityJoin}`:
    case `POST ${Endpoint.CommunityJoin}`:
      requirePost()
      return writeJson(rsp, await communityJoin(req.method === 'POST'))
    case `GET ${Endpoint.Next}`: {
      const post = await getDailyPost(utcDate())
      return writeJson<NextPost>(rsp, {
        url: post?.id !== context.postId ? (post?.url ?? null) : null,
      })
    }
    case `POST ${Endpoint.OnMenuNewPost}`: {
      const post = await createDailyPost()
      return writeJson<UiResponse>(
        rsp,
        post
          ? {
              showToast: {
                text: 'Today’s Ghost Run is open.',
                appearance: 'success',
              },
              navigateTo: post.url,
            }
          : {
              showToast: {
                text: 'Today’s maze is opening. Try again in a moment.',
              },
            },
      )
    }
    case `POST ${Endpoint.OnAppInstall}`:
      await createDailyPost()
      return writeJson<TriggerResponse>(rsp, {})
    case `POST ${Endpoint.OnDailyPost}`:
      await createDailyPost()
      return writeJson<TaskResponse>(rsp, {status: 'ok'})
    default:
      return writeJson(rsp, {error: 'Not found.'}, 404)
  }
}

function requirePost() {
  if (!context.postId) throw new RunError(404, 'Maze not found.')
  return context.postId
}

async function currentPlayer(): Promise<Player | null> {
  const {userId, username} = context
  if (!userId) return null
  const name = username ?? (await reddit.getCurrentUsername())
  return name ? {id: userId, name} : null
}

async function requirePlayer() {
  const player = await currentPlayer()
  if (!player) throw new RunError(401, 'Log in to save a run.')
  return player
}

async function communityJoin(subscribe: boolean): Promise<CommunityJoinStatus> {
  const {subredditName, subredditId, userId} = context
  if (!userId) {
    if (subscribe) throw new RunError(401, 'Log in to join the community.')
    return {subreddit: null, joined: false}
  }
  if (!subredditId || !subredditName)
    throw new RunError(404, 'Community not found.')

  // Devvit keeps membership private. Remember joins confirmed through the game.
  const key = `joined:${subredditId}:${userId}`
  if ((await redis.get(key)) === '1')
    return {subreddit: subredditName, joined: true}
  if (!subscribe) return {subreddit: subredditName, joined: false}

  try {
    await reddit.subscribeToCurrentSubreddit()
  } catch (error) {
    console.error('Could not join Ghost Run community', {subredditId, error})
    throw new RunError(502, 'Couldn’t join the community. Try again.')
  }
  await redis.set(key, '1').catch(error => {
    console.error('Could not save Ghost Run join confirmation', {error})
  })
  return {subreddit: subredditName, joined: true}
}

async function shareResult(
  postId: T3,
  player: Player,
  input: RunRef,
): Promise<ShareResponse> {
  const result = await getRunResult(postId, player.id, input)
  if (!result) return {status: 'copy'}

  const key = `shared:${postId}:${player.id}:${input.attemptId}`
  const claimed = await redis.set(key, 'posting', {
    nx: true,
    expiration: new Date(Date.now() + 45_000),
  })
  if (!claimed)
    return {status: (await redis.get(key)) === 'posted' ? 'posted' : 'copy'}

  let posted = false
  try {
    const comment = await reddit.submitComment({
      id: postId,
      text: resultShareText(result).rich.replaceAll('\n', '\n\n'),
      runAs: 'USER',
    })
    const matches = comment.authorId
      ? comment.authorId === player.id
      : comment.authorName.toLowerCase() === player.name.toLowerCase()
    if (!matches) {
      // An unapproved installation can fall back to the app account.
      await comment.delete()
      return {status: 'copy'}
    }
    posted = true
    await redis.set(key, 'posted')
    return {status: 'posted'}
  } catch (error) {
    console.error('Could not post Ghost Run result', {postId, error})
    return {status: posted ? 'posted' : 'copy'}
  } finally {
    if (!posted) await redis.del(key).catch(() => {})
  }
}

function readMode(value: unknown): Mode {
  if (value === 'ranked' || value === 'practice') return value
  throw new RunError(400, 'Choose a run mode.')
}

function readRunRef({mode, attemptId}: Record<string, unknown>): RunRef {
  if (typeof attemptId !== 'string' || !/^[0-9a-f-]{36}$/.test(attemptId)) {
    throw new RunError(400, 'Invalid run ID.')
  }
  return {attemptId, mode: readMode(mode)}
}

async function readInput(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const maxBytes = MAX_LOG_LENGTH + 256
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes <= maxBytes) chunks.push(chunk)
  }
  if (bytes > maxBytes) throw new RunError(413, 'Run input is too large.')
  try {
    const input: unknown = JSON.parse(Buffer.concat(chunks).toString())
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      return input as Record<string, unknown>
    }
  } catch {
    // Return the same error for invalid JSON and a missing input object.
  }
  throw new RunError(400, 'Invalid run input.')
}

function writeJson<T>(rsp: ServerResponse, json: T, status = 200) {
  const body = JSON.stringify(json)
  rsp.writeHead(status, {
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  })
  rsp.end(body)
}
