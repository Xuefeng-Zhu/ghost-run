import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import type {AddressInfo} from 'node:net'
import {after, afterEach, before, beforeEach, mock, test} from 'node:test'
import {
  type Context,
  reddit,
  redis,
  context as requestContext,
  runWithContext,
} from '@devvit/web/server'
import type {T2, T3} from '@devvit/web/shared'
import {
  DAY_MS,
  Endpoint,
  type Mode,
  type Preview,
  type RunResult,
  resultShareText,
  type StartedRun,
  type Today,
  trapAuthorsLine,
  trapCostLine,
} from '../shared/api.ts'
import {
  BRANCHING_MAZE_VERSION,
  ELEMENTS_MAZE_VERSION,
  generateMaze,
  mazeVersionForDate,
  solveMaze,
} from '../shared/maze.ts'
import {COUNTDOWN_MS, replayRun} from '../shared/replay.ts'
import type {TrapBoard} from '../shared/traps.ts'
import {routeLog} from '../test/route-log.ts'
import {puzzleKey} from './db.ts'
import {onReq} from './server.ts'

type Posting = Parameters<typeof reddit.submitCustomPost>[0]
type Comment = Parameters<typeof reddit.submitComment>[0]
type Member = Parameters<typeof redis.zAdd>[1]
type RangeOptions = Parameters<typeof redis.zRange>[3]
type SetOptions = Parameters<typeof redis.set>[2]

const date = '2026-12-07'
const postId = 't3_maze'
const olderPost = 't3_archive'
const ids = {
  alice: 't2_alice',
  bob: 't2_bob',
  carol: 't2_carol',
  dave: 't2_dave',
} as const
const values = new Map<string, {value: string; expires?: number}>()
const sets = new Map<string, Map<string, number>>()
const versions = new Map<string, number>()
const comments: Comment[] = []
const published: ReturnType<typeof publishedPost>[] = []
let commentMode: 'user' | 'denied' | 'app'
let deletedComments = 0
let abandonAfterPost = false
let conflicts = 0
let synchronizeCommits = false
let releaseCommit: (() => void) | undefined
let origin: string

function read(key: string) {
  const entry = values.get(key)
  return entry && (entry.expires === undefined || Date.now() < entry.expires)
    ? entry.value
    : undefined
}

function touch(key: string) {
  versions.set(key, (versions.get(key) ?? 0) + 1)
}

function write(key: string, value: string, options?: SetOptions) {
  if (options?.nx && read(key) !== undefined) return ''
  values.set(key, {value, expires: options?.expiration?.getTime()})
  touch(key)
  return 'OK'
}

function remove(key: string) {
  const found = values.delete(key)
  if (found) touch(key)
  return Number(found)
}

function add(key: string, members: Member[]) {
  const set = sets.get(key) ?? new Map<string, number>()
  for (const {member, score} of members) set.set(member, score)
  sets.set(key, set)
  touch(key)
  return members.length
}

function sorted(key: string) {
  return Array.from(sets.get(key) ?? [], ([member, score]) => ({
    member,
    score,
  })).sort((a, b) => a.score - b.score || a.member.localeCompare(b.member))
}

function publishedPost(options: Posting) {
  const id: T3 = `t3_created${published.length + 1}`
  return {
    ...options,
    id,
    authorName: 'ghost-run',
    url: `https://www.reddit.com/r/maze/comments/${id.slice(3)}/`,
    getPostData: async () => options.postData,
  }
}

const server = createServer(async (req, rsp) => {
  const user = req.headers['x-test-user']
  const userId: T2 | undefined =
    user === 'guest'
      ? undefined
      : user === 'bob' || user === 'carol' || user === 'dave'
        ? ids[user]
        : ids.alice
  const selectedPost = req.headers['x-test-post']
  assert.ok(typeof selectedPost === 'string' && selectedPost.startsWith('t3_'))
  const context: Context = {
    appName: 'ghost-run',
    appSlug: 'ghost-run',
    appVersion: '0.0.0',
    subredditId: 't5_maze',
    subredditName: 'maze',
    postId: `t3_${selectedPost.slice(3)}`,
    userId,
    username:
      user === 'guest'
        ? undefined
        : user === 'bob'
          ? 'Bob'
          : user === 'carol'
            ? 'Carol'
            : user === 'dave'
              ? 'Dave'
              : 'Alice',
    commentId: undefined,
    postData: undefined,
    loid: undefined,
    snoovatar: undefined,
    metadata: {},
  }
  await runWithContext(context, () => onReq(req, rsp))
})

before(async () => {
  mock.method(redis, 'get', async (key: string) => read(key))
  mock.method(
    redis,
    'set',
    async (key: string, value: string, options?: SetOptions) =>
      write(key, value, options),
  )
  mock.method(redis, 'mGet', async (keys: string[]) =>
    keys.map(key => read(key) ?? null),
  )
  mock.method(redis, 'mSet', async (entries: Record<string, string>) => {
    for (const [key, value] of Object.entries(entries)) write(key, value)
  })
  mock.method(redis, 'del', async (key: string) => remove(key))
  mock.method(redis, 'zCard', async (key: string) => sets.get(key)?.size ?? 0)
  mock.method(redis, 'zScore', async (key: string, member: string) =>
    sets.get(key)?.get(member),
  )
  mock.method(redis, 'zRank', async (key: string, member: string) =>
    sorted(key).findIndex(row => row.member === member),
  )
  mock.method(
    redis,
    'zRange',
    async (key: string, start: number, end: number, options?: RangeOptions) => {
      const rows = sorted(key)
      if (options?.by !== 'score') return rows.slice(start, end + 1)
      const matched = rows.filter(row => row.score >= start && row.score <= end)
      const offset = options.limit?.offset ?? 0
      return matched.slice(
        offset,
        offset + (options.limit?.count ?? matched.length),
      )
    },
  )
  mock.method(redis, 'watch', async (...keys: string[]) => {
    const watched = keys.map(key => versions.get(key))
    const queued: (() => string | number)[] = []
    return {
      async multi() {},
      async mSet(entries: Record<string, string>) {
        queued.push(() => {
          for (const [key, value] of Object.entries(entries)) write(key, value)
          return 'OK'
        })
      },
      async set(key: string, value: string, options?: SetOptions) {
        queued.push(() => write(key, value, options))
      },
      async zAdd(key: string, ...members: Member[]) {
        queued.push(() => add(key, members))
      },
      async del(key: string) {
        queued.push(() => remove(key))
      },
      async exec() {
        if (synchronizeCommits) {
          if (releaseCommit) {
            synchronizeCommits = false
            releaseCommit()
          } else {
            await new Promise<void>(resolve => {
              releaseCommit = resolve
            })
          }
        }
        if (keys.some((key, i) => versions.get(key) !== watched[i])) {
          conflicts++
          return [null]
        }
        return queued.map(command => command())
      },
      async unwatch() {},
      async discard() {},
    }
  })
  mock.method(reddit, 'submitCustomPost', async (options: Posting) => {
    const post = publishedPost(options)
    published.push(post)
    if (abandonAfterPost) {
      abandonAfterPost = false
      throw new Error('Lost acknowledgment')
    }
    return post
  })
  mock.method(reddit, 'getNewPosts', () => ({all: async () => published}))
  mock.method(reddit, 'submitComment', async (options: Comment) => {
    if (commentMode === 'denied') throw new Error('Consent denied')
    comments.push(options)
    return {
      authorId: commentMode === 'app' ? 't2_ghostrun' : ids.alice,
      delete: async () => {
        deletedComments++
      },
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(async () => {
  mock.restoreAll()
  await new Promise<void>((resolve, reject) =>
    server.close(error => (error ? reject(error) : resolve())),
  )
})

beforeEach(() => {
  mock.timers.enable({apis: ['Date'], now: Date.parse(date)})
  values.clear()
  versions.clear()
  sets.clear()
  published.length = comments.length = conflicts = deletedComments = 0
  abandonAfterPost = false
  synchronizeCommits = false
  releaseCommit = undefined
  commentMode = 'user'
  write(puzzleKey(postId), JSON.stringify({date, version: 1}))
  write(puzzleKey(olderPost), JSON.stringify({date: '2026-12-06', version: 1}))
})

afterEach(() => mock.timers.reset())

type Options = {
  user?: keyof typeof ids | 'guest'
  post?: T3
  payload?: object
}
const request = (
  path: string,
  {user = 'alice', post = postId, payload}: Options = {},
) =>
  fetch(origin + path, {
    method: payload ? 'POST' : 'GET',
    headers: {
      'x-test-user': user,
      'x-test-post': post,
      'Content-Type': 'application/json',
    },
    body: payload && JSON.stringify(payload),
  })

async function json<T>(response: Response | Promise<Response>): Promise<T> {
  const rsp = await response
  const data = await rsp.json()
  assert.equal(rsp.status, 200, JSON.stringify(data))
  return data
}

async function start(mode: Mode, options?: Options) {
  return json<StartedRun>(
    request(Endpoint.Start, {...options, payload: {mode, userId: ids.bob}}),
  )
}

async function finish(
  attemptId: string,
  mode: Mode,
  log: string,
  options?: Options,
) {
  return json<RunResult>(
    request(Endpoint.Finish, {
      ...options,
      payload: {attemptId, mode, log, timeMs: 1},
    }),
  )
}

function setDailyDate(date: string, post: T3 = postId) {
  mock.timers.setTime(Date.parse(date))
  write(
    puzzleKey(post),
    JSON.stringify({date, version: mazeVersionForDate(date)}),
  )
}

async function finishRanked(user: keyof typeof ids, pause = 0) {
  const run = await start('ranked', {user})
  const replay = routeLog(run.maze, pause)
  mock.timers.tick(COUNTDOWN_MS + replay.elapsedMs)
  return finish(run.attemptId, 'ranked', replay.log, {user})
}

function submitTrap(payload: object, user: Options['user'] = 'alice') {
  return request(Endpoint.Traps, {payload, user})
}

test('trap placement starts on December 9 and requires an accepted ranked finish', async () => {
  setDailyDate('2026-12-08')
  assert.equal((await finishRanked('alice')).trapAccess, undefined)
  assert.equal((await submitTrap({kind: 'boost', cells: [2]})).status, 409)
  setDailyDate('2026-12-10', olderPost)
  assert.equal(
    (await request(Endpoint.Traps, {post: olderPost, user: 'guest'})).status,
    401,
  )
  const practice = await start('practice', {post: olderPost})
  const replay = routeLog(practice.maze)
  mock.timers.tick(COUNTDOWN_MS + replay.elapsedMs)
  await finish(practice.attemptId, 'practice', replay.log, {post: olderPost})
  assert.equal((await request(Endpoint.Traps, {post: olderPost})).status, 403)
  const ranked = await start('ranked', {post: olderPost})
  assert.equal((await request(Endpoint.Traps, {post: olderPost})).status, 403)
  const rankedReplay = routeLog(ranked.maze)
  mock.timers.tick(COUNTDOWN_MS + rankedReplay.elapsedMs)
  assert.equal(
    (
      await finish(ranked.attemptId, 'ranked', rankedReplay.log, {
        post: olderPost,
      })
    ).trapAccess,
    'available',
  )
})

test('trap submission validates cells, weekday kinds, solvability and score bounds', async () => {
  setDailyDate('2026-12-10')
  await finishRanked('alice')
  const {maze, kinds} = await json<TrapBoard>(request(Endpoint.Traps))
  assert.deepEqual(maze, generateMaze('2026-12-11'))
  assert.deepEqual(kinds, ['portal', 'boost', 'ice', 'conveyor'])
  assert.equal(read('ghost-run:maze:2026-12-11'), undefined)
  const occupied = Number(Object.keys(maze.elements ?? {})[0])
  for (const cell of [
    maze.start,
    1,
    maze.size,
    maze.exit,
    maze.exit - 1,
    maze.exit - maze.size,
    occupied,
  ]) {
    const response = await submitTrap({kind: 'boost', cells: [cell]})
    assert.equal(response.status, 422)
    assert.match((await response.json()).error, /away from the start and exit/)
  }
  for (const [kind, cells, message] of [
    ['mud', [2], /tomorrow’s set/],
    ['portal', [2, 2], /two different cells/],
    ['portal', [3, 20], /runner stuck/],
    ['portal', [2, 3], /changes the fastest time too much/],
  ] as const) {
    const response = await submitTrap({kind, cells})
    assert.equal(response.status, 422)
    assert.match((await response.json()).error, message)
  }
  const placed = await json<TrapBoard>(
    submitTrap({kind: 'portal', cells: [2, 21], name: 'Forged'}),
  )
  assert.equal(placed.access, 'placed')
  assert.deepEqual(placed.maze.traps, [
    {kind: 'portal', cells: [2, 21], name: 'Alice'},
  ])
  assert.deepEqual(placed.maze.elements?.[2], {
    kind: 'portal',
    to: 21,
    group: 2,
  })
  assert.deepEqual(placed.maze.elements?.[21], {
    kind: 'portal',
    to: 2,
    group: 2,
  })
  await finishRanked('bob')
  const together = await submitTrap({kind: 'portal', cells: [7, 18]}, 'bob')
  assert.equal(together.status, 422)
  assert.match(
    (await together.json()).error,
    /changes the fastest time too much/,
  )
})

test('three placements are exclusive and an overtaken runner immediately loses their slot', async () => {
  setDailyDate('2026-12-09')
  await finishRanked('alice')
  await finishRanked('bob', 50)
  await finishRanked('carol', 100)
  synchronizeCommits = true
  const copies = await Promise.all([
    submitTrap({kind: 'boost', cells: [2]}),
    submitTrap({kind: 'boost', cells: [2]}),
  ])
  assert.deepEqual(copies.map(response => response.status).sort(), [200, 409])
  assert.equal(conflicts, 1)
  assert.equal(
    (await submitTrap({kind: 'boost', cells: [2]}, 'bob')).status,
    422,
  )
  await json(submitTrap({kind: 'boost', cells: [3]}, 'bob'))
  await json(submitTrap({kind: 'boost', cells: [4]}, 'carol'))
  assert.equal(
    (await submitTrap({kind: 'boost', cells: [4]}, 'dave')).status,
    403,
  )

  assert.equal((await finishRanked('dave', 75)).trapAccess, 'available')
  assert.equal((await request(Endpoint.Traps, {user: 'carol'})).status, 403)
  assert.equal(
    (await json<Preview>(request(Endpoint.Preview, {user: 'carol'})))
      .trapAccess,
    undefined,
  )
  const available = await json<TrapBoard>(
    request(Endpoint.Traps, {user: 'dave'}),
  )
  assert.equal(available.maze.elements?.[4], undefined)
  await json(submitTrap({kind: 'boost', cells: [4]}, 'dave'))
  assert.equal(
    (await json<Preview>(request(Endpoint.Preview, {user: 'dave'}))).trapAccess,
    'placed',
  )
  assert.equal(read('ghost-run:maze:2026-12-10'), undefined)

  setDailyDate('2026-12-10', olderPost)
  const preview = await json<Preview>(
    request(Endpoint.Preview, {post: olderPost, user: 'guest'}),
  )
  assert.deepEqual(preview.trapAuthors, ['Alice', 'Bob', 'Dave'])
  assert.equal(
    trapAuthorsLine(preview.trapAuthors, preview.date),
    "Today's traps by u/Alice, u/Bob, u/Dave",
  )
  assert.equal(preview.maze.traps?.length, 3)
  assert.equal(read('traps:2026-12-10'), undefined)
  assert.equal(
    (await submitTrap({kind: 'boost', cells: [5]}, 'dave')).status,
    409,
  )
})

test('a playoff tie uses the leaderboard’s first three slots, even when four runners share rank one', async () => {
  setDailyDate('2026-12-09')
  await finishRanked('alice')
  await finishRanked('bob')
  await finishRanked('dave')
  await json(submitTrap({kind: 'boost', cells: [2]}, 'dave'))
  const carol = await finishRanked('carol')
  assert.equal(carol.rank, 1)
  assert.equal(carol.trapAccess, 'available')
  const dave = await json<Today>(request(Endpoint.Today, {user: 'dave'}))
  assert.equal(dave.rankedResult?.rank, 1)
  assert.equal(dave.trapAccess, undefined)
  assert.equal(
    (await json<TrapBoard>(request(Endpoint.Traps, {user: 'carol'}))).maze
      .traps,
    undefined,
  )
})

test('a first maze request racing a placement freezes one consistent version', async () => {
  setDailyDate('2026-12-09')
  await finishRanked('alice')
  const date = '2026-12-10'
  write(
    puzzleKey(olderPost),
    JSON.stringify({date, version: ELEMENTS_MAZE_VERSION}),
  )
  synchronizeCommits = true
  const [placement, preview] = await Promise.all([
    submitTrap({kind: 'boost', cells: [2]}),
    json<Preview>(request(Endpoint.Preview, {user: 'guest', post: olderPost})),
  ])
  assert.equal(conflicts, 1)
  if (placement.ok) {
    assert.deepEqual(preview.trapAuthors, ['Alice'])
    assert.equal(preview.maze.elements?.[2]?.kind, 'boost')
  } else {
    assert.equal(placement.status, 409)
    assert.deepEqual(preview.maze, generateMaze(date))
  }
  assert.equal((await request(Endpoint.Traps)).status, 403)
  assert.deepEqual(
    (
      await json<Preview>(
        request(Endpoint.Preview, {user: 'guest', post: olderPost}),
      )
    ).maze,
    preview.maze,
  )
})

test('cron freezes signed layouts for ranked replays and ghosts, even after a late overtaking finish', async () => {
  const source = '2026-12-11'
  const target = '2026-12-12'
  setDailyDate(source)
  await finishRanked('alice')
  await finishRanked('bob', 50)
  await finishRanked('carol', 100)
  await json(submitTrap({kind: 'mud', cells: [2]}, 'carol'))
  mock.timers.setTime(Date.parse(target) - 1000)
  const late = await start('ranked', {user: 'dave'})
  const lateReplay = routeLog(late.maze, 75)
  mock.timers.setTime(Date.parse(target))
  await json(request(Endpoint.OnDailyPost, {payload: {}}))
  const post = published[0]?.id
  assert.ok(post)
  assert.ok(
    read(`ghost-run:maze:${target}`),
    'cron froze the maze before a player requested it',
  )
  mock.timers.tick(COUNTDOWN_MS + lateReplay.elapsedMs)
  const lateResult = await finish(late.attemptId, 'ranked', lateReplay.log, {
    user: 'dave',
  })
  assert.equal(lateResult.rank, 3)
  assert.equal(lateResult.trapAccess, undefined)

  const preview = await json<Preview>(request(Endpoint.Preview, {post}))
  assert.deepEqual(preview.trapAuthors, ['Carol'])
  assert.equal(
    preview.maze.traps,
    undefined,
    'the locked preview hides the daily layout',
  )
  const guest = await json<Today>(
    request(Endpoint.Today, {post, user: 'guest'}),
  )
  assert.deepEqual(guest.maze?.traps, [
    {kind: 'mud', cells: [2], name: 'Carol'},
  ])
  const ranked = await start('ranked', {post})
  assert.deepEqual(ranked.maze, guest.maze)
  const base = generateMaze(target)
  const signed = routeLog(ranked.maze)
  const unsigned = routeLog(base)
  assert.equal(signed.timeMs, unsigned.timeMs + 66)
  mock.timers.tick(COUNTDOWN_MS + signed.elapsedMs)
  const wrong = await request(Endpoint.Finish, {
    post,
    payload: {mode: 'ranked', attemptId: ranked.attemptId, log: unsigned.log},
  })
  assert.equal(wrong.status, 422)
  const result = await finish(ranked.attemptId, 'ranked', signed.log, {post})
  assert.equal(result.timeMs, signed.timeMs)
  assert.deepEqual(result.trapCost, {name: 'Carol', kind: 'mud', timeMs: 66})
  assert.equal(trapCostLine(result), "u/Carol's mud cost you 0.07s")
  assert.equal(
    trapCostLine({...result, trapCost: {...result.trapCost, timeMs: 594}}),
    "u/Carol's mud cost you 0.6s",
  )
  const second = await start('ranked', {post, user: 'bob'})
  assert.deepEqual(second.maze, ranked.maze)
  assert.equal(
    replayRun(second.maze, second.opponents[0]?.log).timeMs,
    result.timeMs,
  )
  assert.equal((await start('practice', {post})).maze.traps, undefined)

  mock.timers.tick(DAY_MS)
  const archive = await start('practice', {post})
  assert.deepEqual(archive.maze, base)
  assert.deepEqual(archive.opponents, [])
  mock.timers.tick(COUNTDOWN_MS + unsigned.elapsedMs)
  const practice = await finish(archive.attemptId, 'practice', unsigned.log, {
    post,
  })
  assert.equal(trapCostLine(practice), '')
  const receipt = await json<Today>(request(Endpoint.Today, {post}))
  assert.deepEqual(receipt.maze, ranked.maze)
  assert.deepEqual(receipt.rankedResult?.trapCost, result.trapCost)
})

test('frozen days without placements keep their generated layouts, previews and replay times', async () => {
  for (const [date, post] of [
    ['2026-12-09', postId],
    ['2026-12-10', olderPost],
  ] as const) {
    setDailyDate(date, post)
    const base = generateMaze(date)
    const preview = await json<Preview>(request(Endpoint.Preview, {post}))
    assert.deepEqual(preview.maze, generateMaze(date, 3, 'preview'))
    assert.equal(trapAuthorsLine(preview.trapAuthors, date), '')
    assert.deepEqual(JSON.parse(read(`ghost-run:maze:${date}`) ?? 'null'), base)
    const run = await start('ranked', {post})
    assert.deepEqual(run.maze, base)
    const replay = routeLog(base)
    mock.timers.tick(COUNTDOWN_MS + replay.elapsedMs)
    const result = await finish(run.attemptId, 'ranked', replay.log, {post})
    assert.equal(result.timeMs, replay.timeMs)
    assert.equal(trapCostLine(result), '')
  }
})

test('guests see the daily maze and can only tour it locally', async () => {
  const maze = generateMaze(date)
  const preview = await json<Preview>(
    request(Endpoint.Preview, {user: 'guest'}),
  )
  assert.deepEqual(preview, {
    date,
    name: 'Backstreets',
    size: 9,
    version: 1,
    maze,
    total: 0,
    bestTimeMs: null,
  })
  const guest = await json<Today>(request(Endpoint.Today, {user: 'guest'}))
  assert.equal(guest.user, null)
  assert.equal(guest.rankedStatus, 'guest')
  assert.deepEqual(guest.maze, maze)
  assert.deepEqual(guest.community, {total: 0, ghosts: []})
  for (const mode of ['ranked', 'practice']) {
    assert.equal(
      (await request(Endpoint.Start, {user: 'guest', payload: {mode}})).status,
      401,
    )
  }
  assert.equal(
    (await request(Endpoint.Preview, {post: 't3_unknown'})).status,
    404,
  )
  assert.equal((await request(Endpoint.Start)).status, 404)
  assert.equal(
    (
      await request(Endpoint.Start, {
        post: olderPost,
        payload: {mode: 'ranked'},
      })
    ).status,
    409,
  )
})

test('ranked claim is exclusive, replay time is authoritative, and a finish can be retried', async () => {
  const claims = await Promise.all([
    request(Endpoint.Start, {payload: {mode: 'ranked'}}),
    request(Endpoint.Start, {payload: {mode: 'ranked'}}),
  ])
  const accepted = claims.find(response => response.ok)
  assert.ok(accepted)
  assert.deepEqual(claims.map(response => response.status).sort(), [200, 409])
  const {attemptId, maze, opponents, training} =
    await json<StartedRun>(accepted)
  assert.deepEqual(maze, generateMaze(date))
  assert.equal(training, false)
  assert.deepEqual(opponents, [])
  const {log, timeMs} = routeLog(generateMaze(date), 35)
  const ranked = {attemptId, mode: 'ranked', log}
  assert.equal((await request(Endpoint.Finish, {payload: ranked})).status, 422)
  mock.timers.tick(COUNTDOWN_MS + timeMs)
  assert.equal(
    (await request(Endpoint.Finish, {payload: {...ranked, log: '0'}})).status,
    422,
  )
  const trainingMaze = generateMaze(
    date,
    ELEMENTS_MAZE_VERSION,
    'training-fixture',
  )
  assert.equal(
    (
      await request(Endpoint.Finish, {
        payload: {...ranked, log: routeLog(trainingMaze).log},
      })
    ).status,
    422,
  )
  assert.equal(
    (await request(Endpoint.Finish, {user: 'bob', payload: ranked})).status,
    409,
  )
  const result = await finish(attemptId, 'ranked', log)
  assert.equal(result.timeMs, timeMs)
  assert.equal(result.streak, 1)
  assert.equal(result.rank, 1)
  assert.equal(result.total, 1)
  assert.deepEqual(await finish(attemptId, 'ranked', '0'), result)
  const today = await json<Today>(request(Endpoint.Today))
  assert.equal(today.user?.name, 'Alice')
  assert.equal(today.rankedStatus, 'finished')
  assert.deepEqual(today.maze, maze)
  assert.deepEqual(today.rankedResult, result)
  assert.equal(today.rankedReplay, log)
  assert.deepEqual(
    (await json<Today>(request(Endpoint.Today, {post: olderPost}))).community,
    {total: 0, ghosts: []},
  )
  assert.equal(
    (await json<Preview>(request(Endpoint.Preview))).bestTimeMs,
    timeMs,
  )
})

test('new ranked runs and their ghosts use the full per-cell timing', async () => {
  const newDate = '2026-12-08'
  mock.timers.setTime(Date.parse(newDate))
  write(puzzleKey(postId), JSON.stringify({date: newDate, version: 2}))
  const maze = generateMaze(newDate)
  const {log} = routeLog(maze)
  const expected = (solveMaze(maze).length - 1) * 66
  const {attemptId} = await start('ranked')

  mock.timers.tick(COUNTDOWN_MS + expected - 1)
  const early = await request(Endpoint.Finish, {
    payload: {attemptId, mode: 'ranked', log},
  })
  assert.equal(early.status, 422)
  assert.deepEqual(await early.json(), {
    error: 'The replay is longer than the elapsed run.',
  })
  mock.timers.tick(1)
  assert.equal((await finish(attemptId, 'ranked', log)).timeMs, expected)

  const {opponents} = await start('ranked', {user: 'bob'})
  assert.equal(opponents.length, 1)
  const [ghost] = opponents
  assert.ok(ghost)
  assert.equal(ghost.timeMs, expected)
  assert.equal(replayRun(maze, ghost.log).timeMs, expected)
})

test('v3 ranked validation separates elapsed time from the orb-adjusted ghost score', async () => {
  const date = '2026-12-15'
  mock.timers.setTime(Date.parse(date))
  write(
    puzzleKey(postId),
    JSON.stringify({date, version: ELEMENTS_MAZE_VERSION}),
  )
  const preview = await json<Preview>(request(Endpoint.Preview))
  assert.equal(preview.version, ELEMENTS_MAZE_VERSION)
  assert.ok(preview.maze.elements)
  const lobby = await json<Today>(request(Endpoint.Today))
  assert.deepEqual(lobby.elementKinds, ['portal', 'boost', 'orb'])
  assert.equal(lobby.maze, null)

  const {attemptId, maze} = await start('ranked')
  const {log, timeMs, elapsedMs} = routeLog(maze)
  assert.equal(elapsedMs - timeMs, 300)
  assert.notDeepEqual(preview.maze.passages, maze.passages)
  mock.timers.tick(COUNTDOWN_MS + elapsedMs - 1)
  const early = await request(Endpoint.Finish, {
    payload: {attemptId, mode: 'ranked', log},
  })
  assert.equal(early.status, 422)
  assert.deepEqual(await early.json(), {
    error: 'The replay is longer than the elapsed run.',
  })

  mock.timers.tick(1)
  assert.equal((await finish(attemptId, 'ranked', log)).timeMs, timeMs)
  const next = await start('ranked', {user: 'bob'})
  assert.deepEqual(next.maze, maze)
  const [ghost] = next.opponents
  assert.ok(ghost)
  assert.equal(ghost.timeMs, timeMs)
  const playback = replayRun(next.maze, ghost.log)
  assert.equal(playback.elapsedMs, elapsedMs)
  assert.deepEqual(playback.segments, replayRun(maze, log).segments)
  assert.ok(
    playback.segments.some(segment =>
      segment.arrivals?.some(arrival => arrival.effect === 'portal'),
    ),
  )
})

test('concurrent ranked finishes keep stable ranks, with tied times sharing a place', async () => {
  const [alice, bob, carol] = await Promise.all([
    start('ranked'),
    start('ranked', {user: 'bob'}),
    start('ranked', {user: 'carol'}),
  ])
  const maze = generateMaze(date)
  const slower = routeLog(maze, 100)
  const faster = routeLog(maze)
  mock.timers.tick(COUNTDOWN_MS + slower.timeMs)
  synchronizeCommits = true
  const fastResults = await Promise.all([
    finish(alice.attemptId, 'ranked', faster.log),
    finish(bob.attemptId, 'ranked', faster.log, {user: 'bob'}),
  ])
  assert.deepEqual(
    fastResults.map(result => result.rank),
    [1, 1],
  )
  assert.deepEqual(fastResults.map(result => result.total).sort(), [1, 2])
  assert.ok(fastResults.every(result => result.crown?.kind !== 'taken'))
  assert.ok(conflicts > 0)
  const result = await finish(carol.attemptId, 'ranked', slower.log, {
    user: 'carol',
  })
  assert.equal(result.rank, 3)
  assert.equal(result.total, 3)
  const lobby = await json<Today>(request(Endpoint.Today, {user: 'guest'}))
  assert.deepEqual(
    lobby.community.ghosts
      .filter(ghost => ghost.crown)
      .map(ghost => ghost.name),
    ['Alice'],
  )
  assert.equal(
    (await json<Today>(request(Endpoint.Today, {user: 'bob'}))).rankedResult
      ?.crown,
    undefined,
  )
})

test('the crown follows accepted ranked finishes and appears in server and copy shares', async () => {
  const bob = await start('ranked', {user: 'bob'})
  assert.deepEqual(bob.opponents, [])
  assert.equal(
    (await json<Preview>(request(Endpoint.Preview))).crown,
    undefined,
  )

  const slow = routeLog(bob.maze, 125)
  mock.timers.tick(COUNTDOWN_MS + slow.elapsedMs)
  const first = await finish(bob.attemptId, 'ranked', slow.log, {user: 'bob'})
  assert.deepEqual(first.crown, {kind: 'holding'})
  assert.match(resultShareText(first).plain, /👑 Holding the crown$/)
  assert.deepEqual((await json<Preview>(request(Endpoint.Preview))).crown, {
    name: 'Bob',
    timeMs: slow.timeMs,
  })

  // Results saved before crowns still show the current holder on reload.
  const bobKey = `played:${postId}:${ids.bob}`
  const stored = JSON.parse(read(bobKey) ?? '{}')
  delete stored.result.crown
  write(bobKey, JSON.stringify(stored))
  const bobReceipt = async () =>
    (await json<Today>(request(Endpoint.Today, {user: 'bob'}))).rankedResult
  assert.deepEqual((await bobReceipt())?.crown, {kind: 'holding'})

  const alice = await start('ranked')
  assert.deepEqual(
    alice.opponents.filter(ghost => ghost.crown),
    [
      {
        name: 'Bob',
        timeMs: slow.timeMs,
        log: slow.log,
        fieldIndex: 0,
        self: false,
        crown: true,
      },
    ],
  )
  const carol = await start('ranked', {user: 'carol'})
  const quicker = routeLog(carol.maze, 30)
  mock.timers.tick(COUNTDOWN_MS + quicker.elapsedMs)
  const second = await finish(carol.attemptId, 'ranked', quicker.log, {
    user: 'carol',
  })
  assert.deepEqual(second.crown, {kind: 'taken', from: 'Bob'})
  assert.equal((await bobReceipt())?.crown, undefined)

  const fastest = routeLog(alice.maze)
  const result = await finish(alice.attemptId, 'ranked', fastest.log)
  assert.deepEqual(result.crown, {kind: 'taken', from: 'Carol'})
  assert.deepEqual(await finish(alice.attemptId, 'ranked', '0'), result)
  assert.deepEqual((await json<Preview>(request(Endpoint.Preview))).crown, {
    name: 'Alice',
    timeMs: fastest.timeMs,
  })
  const crownLine = '👑 Took the crown from u/Carol'
  const {rich, plain} = resultShareText(result)
  assert.equal(rich.split('\n').at(-1), crownLine)
  assert.equal(plain.split('\n').at(-1), crownLine)
  assert.deepEqual(
    await json(
      request(Endpoint.Share, {
        payload: {
          mode: 'ranked',
          attemptId: alice.attemptId,
          crown: {kind: 'taken', from: 'Spoof'},
        },
      }),
    ),
    {status: 'posted'},
  )
  const comment = comments[0]
  assert.ok(comment && 'text' in comment)
  assert.equal(comment.text.split('\n\n').at(-1), crownLine)
})

test('signed-in practice uses a fresh solo training maze before ranked', async () => {
  const maze = generateMaze(date)
  const {attemptId} = await start('ranked', {user: 'bob'})
  const ranked = routeLog(maze)
  mock.timers.tick(COUNTDOWN_MS + ranked.timeMs)
  await finish(attemptId, 'ranked', ranked.log, {user: 'bob'})

  const lobby = await json<Today>(request(Endpoint.Today))
  assert.equal(lobby.rankedStatus, 'available')
  assert.equal(lobby.maze, null)
  assert.equal(lobby.rankedReplay, null)
  assert.equal(lobby.community.ghosts[0]?.name, 'Bob')
  assert.ok(!('log' in (lobby.community.ghosts[0] ?? {})))
  const preview = await json<Preview>(request(Endpoint.Preview))
  assert.deepEqual(preview.maze, generateMaze(date, 1, 'preview'))
  assert.notDeepEqual(preview.maze.passages, maze.passages)
  const guest = await json<Today>(request(Endpoint.Today, {user: 'guest'}))
  assert.ok(!guest.user)
  assert.equal(guest.community.ghosts[0]?.log, ranked.log)

  const first = await start('practice')
  assert.equal(first.training, true)
  assert.equal(first.maze.version, ELEMENTS_MAZE_VERSION)
  assert.deepEqual(
    first.maze,
    generateMaze(date, ELEMENTS_MAZE_VERSION, first.attemptId),
  )
  assert.equal(first.maze.size, maze.size)
  assert.notDeepEqual(first.maze.passages, maze.passages)
  assert.deepEqual(first.opponents, [])
  const practice = routeLog(first.maze)
  mock.timers.tick(COUNTDOWN_MS + practice.elapsedMs)
  const result = await finish(first.attemptId, 'practice', practice.log)
  assert.equal(result.training, true)
  assert.equal(result.timeMs, practice.timeMs)
  assert.equal(result.rank, 0)
  assert.equal(result.raced, 0)
  assert.deepEqual(await finish(first.attemptId, 'practice', '0'), result)
  assert.equal(read(`played:${postId}:${ids.alice}`), undefined)
  assert.equal(read(`replay:${postId}:${ids.alice}`), undefined)
  assert.equal(read(`practice:${postId}:${ids.alice}`), undefined)
  assert.deepEqual(sorted(`runs:${postId}`), [
    {member: ids.bob, score: ranked.timeMs},
  ])
  assert.deepEqual(sorted(`streak:${ids.alice}`), [])
  assert.deepEqual(await json<Today>(request(Endpoint.Today)), lobby)

  const second = await start('practice')
  assert.equal(second.training, true)
  assert.notEqual(second.attemptId, first.attemptId)
  assert.deepEqual(
    second.maze,
    generateMaze(date, ELEMENTS_MAZE_VERSION, second.attemptId),
  )
  assert.notDeepEqual(second.maze.passages, first.maze.passages)
  assert.deepEqual(second.opponents, [])
})

test('signed-in practice keeps using fresh solo training mazes after a ranked finish', async () => {
  const maze = generateMaze(date)
  for (let index = 1; index <= 6; index++) {
    const id = `t2_existing${index}`
    const {timeMs, log} = routeLog(maze, index * 100)
    add(`runs:${postId}`, [{member: id, score: timeMs}])
    write(
      `replay:${postId}:${id}`,
      JSON.stringify({name: `Runner${index}`, timeMs, log}),
    )
  }
  const ranked = await start('ranked')
  assert.deepEqual(
    ranked.opponents.map(ghost => ghost.name),
    ['Runner1', 'Runner2', 'Runner3', 'Runner4', 'Runner5'],
  )
  const slower = routeLog(maze, 550)
  mock.timers.tick(COUNTDOWN_MS + slower.timeMs)
  await finish(ranked.attemptId, 'ranked', slower.log)
  const preview = await json<Preview>(request(Endpoint.Preview))
  assert.deepEqual(preview.maze, maze)
  assert.equal(preview.total, 7)
  const rankedScores = sorted(`runs:${postId}`)
  const rankedStreak = sorted(`streak:${ids.alice}`)
  const rankedLobby = await json<Today>(request(Endpoint.Today))

  const first = await start('practice')
  assert.equal(first.training, true)
  assert.deepEqual(
    first.maze,
    generateMaze(date, ELEMENTS_MAZE_VERSION, first.attemptId),
  )
  assert.notDeepEqual(first.maze.passages, maze.passages)
  assert.deepEqual(first.opponents, [])
  const practice = routeLog(first.maze)
  mock.timers.tick(COUNTDOWN_MS + practice.elapsedMs)
  const result = await finish(first.attemptId, 'practice', practice.log)
  assert.equal(result.training, true)
  assert.equal(result.timeMs, practice.timeMs)
  assert.equal(result.raced, 0)
  assert.equal(result.rank, 0)
  assert.equal(result.personalBest, false)

  const second = await start('practice')
  assert.equal(second.training, true)
  assert.notEqual(second.attemptId, first.attemptId)
  assert.deepEqual(
    second.maze,
    generateMaze(date, ELEMENTS_MAZE_VERSION, second.attemptId),
  )
  assert.notDeepEqual(second.maze.passages, first.maze.passages)
  assert.deepEqual(second.opponents, [])
  assert.deepEqual(
    JSON.parse(read(`replay:${postId}:${ids.alice}`) ?? 'null'),
    {name: 'Alice', log: slower.log, timeMs: slower.timeMs},
  )
  assert.equal(read(`practice:${postId}:${ids.alice}`), undefined)
  assert.deepEqual(sorted(`runs:${postId}`), rankedScores)
  assert.deepEqual(sorted(`streak:${ids.alice}`), rankedStreak)
  assert.deepEqual(await json<Today>(request(Endpoint.Today)), rankedLobby)
})

test('leaving ranked keeps practice on training mazes', async () => {
  const ranked = await start('ranked')
  const ref = {attemptId: ranked.attemptId, mode: 'ranked'}
  await json(request(Endpoint.Leave, {payload: ref}))
  assert.equal(
    (
      await request(Endpoint.Finish, {
        payload: {...ref, log: routeLog(ranked.maze).log},
      })
    ).status,
    409,
  )
  const lobby = await json<Today>(request(Endpoint.Today))
  assert.equal(lobby.rankedStatus, 'spent')
  assert.equal(lobby.maze, null)
  assert.equal((await start('practice')).training, true)
})

test('training sessions started under either earlier version can still finish', async () => {
  for (const version of [undefined, BRANCHING_MAZE_VERSION]) {
    const attemptId = `00000000-0000-0000-0000-00000000000${version ?? 1}`
    write(
      `session:${postId}:${ids.alice}:${attemptId}`,
      JSON.stringify({
        id: attemptId,
        startedAt: Date.now(),
        opponents: [],
        training: true,
        trainingVersion: version,
      }),
    )
    const {log, timeMs} = routeLog(generateMaze(date, version ?? 1, attemptId))
    mock.timers.tick(COUNTDOWN_MS + timeMs)
    const result = await finish(attemptId, 'practice', log)
    assert.equal(result.training, true)
    assert.equal(result.timeMs, timeMs)
  }
})

test('practice keeps its starting maze across midnight and archived mazes remain playable', async () => {
  const ranked = await start('ranked')
  const slower = routeLog(ranked.maze, 100)
  mock.timers.tick(COUNTDOWN_MS + slower.timeMs)
  await finish(ranked.attemptId, 'ranked', slower.log)

  mock.timers.setTime(Date.parse(date) + DAY_MS - 1000)
  const run = await start('practice')
  assert.equal(run.training, true)
  const {log, timeMs, elapsedMs} = routeLog(run.maze)
  mock.timers.tick(COUNTDOWN_MS + elapsedMs)
  assert.equal((await finish(run.attemptId, 'practice', log)).timeMs, timeMs)
  const archive = await start('practice')
  assert.equal(archive.training, false)
  assert.deepEqual(archive.maze, ranked.maze)
  assert.deepEqual(archive.opponents, [
    {
      name: 'Alice',
      timeMs: slower.timeMs,
      log: slower.log,
      fieldIndex: 0,
      self: true,
    },
  ])
  const faster = routeLog(archive.maze)
  mock.timers.tick(COUNTDOWN_MS + faster.timeMs)
  const result = await finish(archive.attemptId, 'practice', faster.log)
  assert.equal(result.training, undefined)
  assert.equal(result.rank, 1)
  assert.equal(result.raced, 1)
  assert.equal(result.personalBest, true)
})

test('streaks count previous UTC finishes and expire after a missed day', async () => {
  const key = `streak:${ids.alice}`
  const today = Date.parse(date) / DAY_MS
  for (let offset = 1; offset <= 64; offset++) {
    const day = today - offset
    add(key, [
      {member: new Date(day * DAY_MS).toISOString().slice(0, 10), score: day},
    ])
  }
  assert.equal((await json<Today>(request(Endpoint.Today))).streak, 64)
  const ranked = await start('ranked')
  const {log, timeMs} = routeLog(generateMaze(date))
  mock.timers.tick(COUNTDOWN_MS + timeMs)
  assert.equal((await finish(ranked.attemptId, 'ranked', log)).streak, 65)

  mock.timers.setTime(Date.parse(date) + 2 * DAY_MS)
  write(
    puzzleKey('t3_future'),
    JSON.stringify({date: '2026-12-09', version: 1}),
  )
  assert.equal(
    (await json<Today>(request(Endpoint.Today, {post: 't3_future'}))).streak,
    0,
  )
})

test('install, mod menu and midnight cron share publication and save each post date', async () => {
  await json(request(Endpoint.OnAppInstall, {payload: {}}))
  await json(request(Endpoint.OnDailyPost, {payload: {name: 'daily-post'}}))
  const menu = await json<{navigateTo: string}>(
    request(Endpoint.OnMenuNewPost, {payload: {}}),
  )
  assert.equal(published.length, 1)
  const [first] = published
  assert.ok(first)
  assert.equal(menu.navigateTo, first.url)
  assert.equal(first.entry, 'default')
  assert.equal(first.runAs, 'APP')
  assert.equal(first.title, 'Ghost Run #1 — Mon Dec 7, 9×9')
  assert.deepEqual(first.postData, {ghostRunDate: date, mazeVersion: 1})
  assert.equal(
    (await json<Preview>(request(Endpoint.Preview, {post: first.id}))).date,
    date,
  )

  mock.timers.tick(DAY_MS)
  await Promise.all([
    json(request(Endpoint.OnDailyPost, {payload: {name: 'daily-post'}})),
    json(request(Endpoint.OnMenuNewPost, {payload: {}})),
  ])
  assert.equal(published.length, 2)
  const second = published[1]
  assert.ok(second)
  assert.equal(second.title, 'Ghost Run #2 — Tue Dec 8, 11×11')
  assert.deepEqual(second.postData, {
    ghostRunDate: '2026-12-08',
    mazeVersion: 2,
  })
  assert.deepEqual(await json(request(Endpoint.Next, {post: first.id})), {
    url: second.url,
  })
  assert.equal(
    (await json<Preview>(request(Endpoint.Preview, {post: first.id}))).date,
    date,
  )
  const preview = await json<Preview>(
    request(Endpoint.Preview, {post: second.id}),
  )
  assert.equal(preview.date, '2026-12-08')
  assert.equal(preview.version, 2)
  assert.deepEqual(
    (await json<Today>(request(Endpoint.Today, {post: second.id}))).maze,
    null,
  )
  assert.deepEqual(preview.maze, generateMaze(preview.date, 2, 'preview'))

  mock.timers.tick(DAY_MS)
  await json(request(Endpoint.OnDailyPost, {payload: {name: 'daily-post'}}))
  const third = published[2]
  assert.ok(third)
  assert.equal(third.title, 'Ghost Run #3 — Wed Dec 9, 13×13')
  assert.deepEqual(third.postData, {ghostRunDate: '2026-12-09', mazeVersion: 3})
  const v3Preview = await json<Preview>(
    request(Endpoint.Preview, {post: third.id}),
  )
  assert.deepEqual(v3Preview.maze, generateMaze('2026-12-09', 3, 'preview'))
  assert.ok(v3Preview.maze.elements)
})

test('an ambiguous publication is reconciled before submitting another post', async t => {
  t.mock.method(console, 'error', () => {})
  abandonAfterPost = true
  const first = await request(Endpoint.OnDailyPost, {payload: {}})
  assert.equal(first.status, 500)
  mock.timers.tick(46_000)
  const menu = await json<{navigateTo: string}>(
    request(Endpoint.OnMenuNewPost, {payload: {}}),
  )
  assert.equal(published.length, 1)
  const [existing] = published
  assert.ok(existing)
  assert.equal(menu.navigateTo, existing.url)
  assert.equal(
    (await json<Preview>(request(Endpoint.Preview, {post: existing.id}))).date,
    date,
  )
})

test('share posts the verified spoiler-free result once and supports copy fallback', async t => {
  t.mock.method(console, 'error', () => {})
  const practice = await start('practice')
  const {log, elapsedMs} = routeLog(practice.maze)
  mock.timers.tick(COUNTDOWN_MS + elapsedMs)
  await finish(practice.attemptId, 'practice', log)
  const payload = {
    mode: 'practice',
    attemptId: practice.attemptId,
    text: 'spoiler',
    timeMs: 1,
  }
  assert.deepEqual(
    await json(request(Endpoint.Share, {user: 'bob', payload})),
    {status: 'copy'},
  )
  commentMode = 'denied'
  assert.deepEqual(await json(request(Endpoint.Share, {payload})), {
    status: 'copy',
  })
  commentMode = 'app'
  assert.deepEqual(await json(request(Endpoint.Share, {payload})), {
    status: 'copy',
  })
  assert.equal(deletedComments, 1)
  commentMode = 'user'
  assert.deepEqual(await json(request(Endpoint.Share, {payload})), {
    status: 'posted',
  })
  assert.deepEqual(await json(request(Endpoint.Share, {payload})), {
    status: 'posted',
  })
  assert.equal(comments.length, 2)
  const comment = comments[1]
  assert.ok(comment && 'text' in comment)
  assert.equal(comment.runAs, 'USER')
  assert.equal(comment.id, postId)
  assert.match(comment.text, /Ghost Run · 2026-12-07/)
  assert.match(comment.text, /Training maze/)
  assert.ok(!comment.text.includes('crown'))
  assert.ok(!comment.text.includes(log) && !comment.text.includes('spoiler'))
})

test('the community join is available only to signed-in players', async t => {
  const subscribe = t.mock.method(
    reddit,
    'subscribeToCurrentSubreddit',
    async () => {},
  )
  assert.deepEqual(
    await json(request(Endpoint.CommunityJoin, {user: 'guest'})),
    {
      subreddit: null,
      joined: false,
    },
  )
  const response = await request(Endpoint.CommunityJoin, {
    user: 'guest',
    payload: {userId: ids.alice},
  })
  assert.equal(response.status, 401)
  assert.equal(subscribe.mock.callCount(), 0)
})

test('joining uses the current Reddit context and remembers the confirmation across posts', async t => {
  const subscribe = t.mock.method(
    reddit,
    'subscribeToCurrentSubreddit',
    async () => {
      assert.equal(requestContext.userId, ids.alice)
      assert.equal(requestContext.subredditName, 'maze')
    },
  )
  const available = {subreddit: 'maze', joined: false}
  const joined = {subreddit: 'maze', joined: true}
  assert.deepEqual(await json(request(Endpoint.CommunityJoin)), available)
  assert.equal(subscribe.mock.callCount(), 0)
  assert.deepEqual(
    await json(
      request(Endpoint.CommunityJoin, {
        payload: {userId: ids.bob, subreddit: 'elsewhere'},
      }),
    ),
    joined,
  )
  assert.deepEqual(
    await json(request(Endpoint.CommunityJoin, {post: olderPost})),
    joined,
  )
  assert.deepEqual(
    await json(request(Endpoint.CommunityJoin, {user: 'bob'})),
    available,
  )
  assert.deepEqual(
    await json(request(Endpoint.CommunityJoin, {payload: {}})),
    joined,
  )
  assert.equal(subscribe.mock.callCount(), 1)
})

test('an unsuccessful community join stays available for retry', async t => {
  t.mock.method(console, 'error', () => {})
  let unavailable = true
  const subscribe = t.mock.method(
    reddit,
    'subscribeToCurrentSubreddit',
    async () => {
      if (unavailable) throw new Error('Reddit unavailable')
    },
  )
  const join = () => request(Endpoint.CommunityJoin, {payload: {}})
  const response = await join()
  assert.equal(response.status, 502)
  assert.deepEqual(await json(request(Endpoint.CommunityJoin)), {
    subreddit: 'maze',
    joined: false,
  })
  unavailable = false
  assert.deepEqual(await json(join()), {subreddit: 'maze', joined: true})
  assert.equal(subscribe.mock.callCount(), 2)
})
