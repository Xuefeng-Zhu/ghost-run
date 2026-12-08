import {
  type CommunityJoinStatus,
  Endpoint,
  type FinishInput,
  type Mode,
  type NextPost,
  type Preview,
  type RunRef,
  type RunResult,
  type ShareResponse,
  type StartedRun,
  type Today,
} from '../shared/api.ts'
import type {TrapBoard, TrapChoice} from '../shared/traps.ts'

async function request<T>(endpoint: string, body?: object): Promise<T> {
  const response = await fetch(
    endpoint,
    body
      ? {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(body),
        }
      : undefined,
  )
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload) {
    throw new Error(payload?.error ?? 'Ghost Run is temporarily unavailable.')
  }
  return payload
}

export const getPreview = () => request<Preview>(Endpoint.Preview)
export const getToday = () => request<Today>(Endpoint.Today)
export const getCommunityJoin = () =>
  request<CommunityJoinStatus>(Endpoint.CommunityJoin)
export const joinCurrentCommunity = () =>
  request<CommunityJoinStatus>(Endpoint.CommunityJoin, {})
export const getNextPost = () => request<NextPost>(Endpoint.Next)
export const beginRun = (mode: Mode) =>
  request<StartedRun>(Endpoint.Start, {mode})
export const submitResult = (input: FinishInput) =>
  request<RunResult>(Endpoint.Finish, input)
export const abandonRun = (input: RunRef) => request(Endpoint.Leave, input)
export const postResult = (input: RunRef) =>
  request<ShareResponse>(Endpoint.Share, input)
export const getTrapBoard = () => request<TrapBoard>(Endpoint.Traps)
export const saveTrap = (choice: TrapChoice) =>
  request<TrapBoard>(Endpoint.Traps, choice)
