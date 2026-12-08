import {context, reddit, redis} from '@devvit/web/server'
import type {T3} from '@devvit/web/shared'
import {DAY_MS, utcDate} from '../shared/api.ts'
import {mazeDay, mazeVersionForDate} from '../shared/maze.ts'
import {freezeDailyMaze, type Puzzle, puzzleKey} from './db.ts'

type DailyPost = {id: T3; url: string}
type Publication = DailyPost | {pending: true}

const FIRST_DATE = 'ghost-run:first-date'
const publicationKey = (date: string) => `ghost-run:post:${date}`

export async function getDailyPost(date: string): Promise<DailyPost | null> {
  const raw = await redis.get(publicationKey(date))
  const record: Publication | null = raw ? JSON.parse(raw) : null
  return record && 'id' in record ? record : null
}

const titleFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
})

function dailyTitle(date: string, firstDate: string, size: number) {
  const edition =
    Math.round((Date.parse(date) - Date.parse(firstDate)) / DAY_MS) + 1
  const label = titleFormat.format(new Date(date)).replace(',', '')
  return `Ghost Run #${edition} — ${label}, ${size}×${size}`
}

export async function createDailyPost(
  date = utcDate(),
): Promise<DailyPost | null> {
  const existing = await getDailyPost(date)
  if (existing) {
    const raw = await redis.get(puzzleKey(existing.id))
    if (raw) await freezeDailyMaze(JSON.parse(raw))
    return existing
  }

  // The lease exceeds Devvit's 30-second request lifetime. Keep it on failure
  // so a retry can find a post whose submit call timed out after publishing it.
  const lock = `ghost-run:publish-lock:${date}`
  const locked = await redis.set(lock, '1', {
    nx: true,
    expiration: new Date(Date.now() + 45_000),
  })
  if (!locked) return getDailyPost(date)

  const key = publicationKey(date)
  const raw = await redis.get(key)
  const record: Publication | null = raw ? JSON.parse(raw) : null
  if (record && 'id' in record) return record

  await redis.set(FIRST_DATE, date, {nx: true})
  const firstDate = await redis.get(FIRST_DATE)
  if (!firstDate) throw new Error('Ghost Run first date is missing')
  const puzzle: Puzzle = {date, version: mazeVersionForDate(date)}
  const title = dailyTitle(date, firstDate, mazeDay(date).size)
  const {appSlug, subredditName} = context

  let post: DailyPost | undefined
  if (record?.pending) {
    const recent = await reddit.getNewPosts({subredditName, limit: 100}).all()
    for (const candidate of recent) {
      if (
        candidate.title !== title ||
        candidate.authorName.toLowerCase() !== appSlug.toLowerCase()
      )
        continue
      const data = await candidate.getPostData()
      if (data?.ghostRunDate !== date || typeof data.mazeVersion !== 'number')
        continue
      puzzle.version = data.mazeVersion
      post = {id: candidate.id, url: candidate.url}
      break
    }
  }

  await freezeDailyMaze(puzzle)
  if (!post) {
    await redis.set(key, JSON.stringify({pending: true} satisfies Publication))
    const created = await reddit.submitCustomPost({
      subredditName,
      runAs: 'APP',
      entry: 'default',
      title,
      postData: {ghostRunDate: date, mazeVersion: puzzle.version},
      textFallback: {
        text: 'One maze a day. Race the ghosts of the runners who came before you.',
      },
    })
    post = {id: created.id, url: created.url}
  }

  await redis.mSet({
    [puzzleKey(post.id)]: JSON.stringify(puzzle),
    [key]: JSON.stringify(post),
  })
  return post
}
