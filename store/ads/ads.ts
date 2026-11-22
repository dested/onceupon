#!/usr/bin/env bun
/**
 * Apple Ads Platform API client for Squiggletale (https://api.ads.apple.com/v1, OAuth2 client credentials).
 *
 *   bun store/ads/ads.ts me                         who the API user is (userId, orgId)
 *   bun store/ads/ads.ts acls                       ad accounts this user can reach, with roles
 *   bun store/ads/ads.ts eligibility                can Squiggletale (adamId 6815029998) advertise, where
 *   bun store/ads/ads.ts GET    /v1/ad-accounts/<id>
 *   bun store/ads/ads.ts POST   /v1/campaigns/query --data '{}'
 *   bun store/ads/ads.ts PUT    /v1/campaigns/<id> --file payload.json
 *   bun store/ads/ads.ts DELETE /v1/keywords/<id>
 *
 * Setup lives in .secrets/apple-ads/ (gitignored): private-key.pem (PKCS8 P-256; its public half was pasted into
 * Apple Ads > Account Settings > API) and apple-ads.env with APPLE_ADS_CLIENT_ID, APPLE_ADS_TEAM_ID, APPLE_ADS_KEY_ID
 * and optionally APPLE_ADS_ACCOUNT_ID (otherwise the first ad account from /v1/acls). Keys are never printed.
 * Exit 0 on 2xx, 1 on an API error, 2 on usage or missing setup.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ADAM_ID = '6815029998'
const API = 'https://api.ads.apple.com'
const DIR = fileURLToPath(new URL('../../.secrets/apple-ads/', import.meta.url))
/** Paths Apple serves without an ad-account context header. */
const NO_CONTEXT = [/^\/v1\/me$/, /^\/v1\/acls$/, /^\/v1\/orgs\//, /^\/v1\/advertiser-resources/, /^\/v1\/ad-accounts$/]

class SetupError extends Error {}

interface Creds {
  clientId: string
  teamId: string
  keyId: string
  accountId: string | undefined
  pem: string
}

function loadCreds(): Creds {
  const envFile = join(DIR, 'apple-ads.env')
  const keyFile = join(DIR, 'private-key.pem')
  if (!existsSync(keyFile)) throw new SetupError(`missing ${keyFile}: generate it (openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256)`)
  if (!existsSync(envFile))
    throw new SetupError(`missing ${envFile}: paste the clientId/teamId/keyId Apple Ads shows under Account Settings > API as APPLE_ADS_CLIENT_ID=, APPLE_ADS_TEAM_ID=, APPLE_ADS_KEY_ID=`)
  const vars = new Map<string, string>()
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m && m[1] !== undefined && m[2] !== undefined) vars.set(m[1], m[2].replace(/^["']|["']$/g, ''))
  }
  const clientId = vars.get('APPLE_ADS_CLIENT_ID')
  const teamId = vars.get('APPLE_ADS_TEAM_ID')
  const keyId = vars.get('APPLE_ADS_KEY_ID')
  if (!clientId || !teamId || !keyId) throw new SetupError(`${envFile}: needs APPLE_ADS_CLIENT_ID, APPLE_ADS_TEAM_ID and APPLE_ADS_KEY_ID`)
  return { clientId, teamId, keyId, accountId: vars.get('APPLE_ADS_ACCOUNT_ID') || undefined, pem: readFileSync(keyFile, 'utf8') }
}

/** The client secret: an ES256 JWT signed with our private key (Apple allows up to 180 days; we mint one per run). */
async function clientSecret(c: Creds): Promise<string> {
  if (!c.pem.includes('BEGIN PRIVATE KEY')) throw new SetupError('private-key.pem must be PKCS8 (BEGIN PRIVATE KEY): openssl pkcs8 -topk8 -nocrypt')
  const der = Buffer.from(c.pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const now = Math.floor(Date.now() / 1000)
  const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const head = enc({ alg: 'ES256', kid: c.keyId })
  const body = enc({ iss: c.teamId, sub: c.clientId, aud: 'https://appleid.apple.com', iat: now, exp: now + 3600 })
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`${head}.${body}`))
  return `${head}.${body}.${Buffer.from(new Uint8Array(sig)).toString('base64url')}`
}

let cached: { token: string; creds: Creds; accountId?: string } | undefined

async function session(): Promise<{ token: string; creds: Creds; accountId?: string }> {
  if (cached) return cached
  const creds = loadCreds()
  const form = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: creds.clientId,
    client_secret: await clientSecret(creds),
    scope: 'searchadsorg',
  })
  const res = await fetch('https://appleid.apple.com/auth/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  })
  const json: unknown = await res.json().catch(() => null)
  const token = typeof json === 'object' && json !== null && 'access_token' in json && typeof json.access_token === 'string' ? json.access_token : undefined
  if (!res.ok || !token) throw new SetupError(`token request failed (HTTP ${res.status}): ${JSON.stringify(json)}. Check the three IDs in apple-ads.env and that the public key in Apple Ads matches public-key.pem`)
  cached = { token, creds }
  return cached
}

export async function accountId(): Promise<string> {
  const s = await session()
  if (s.accountId) return s.accountId
  if (s.creds.accountId) return (s.accountId = s.creds.accountId)
  const r = await ads('GET', '/v1/acls')
  const id = firstAccountId(r.json)
  if (!id) throw new SetupError('no ad account on /v1/acls: create one in Apple Ads (App Store, linked to QuickGame World) or via POST /v1/ad-accounts')
  return (s.accountId = id)
}

function firstAccountId(json: unknown): string | undefined {
  if (typeof json !== 'object' || json === null || !('result' in json)) return undefined
  const result = json.result
  if (typeof result !== 'object' || result === null || !('acls' in result) || !Array.isArray(result.acls)) return undefined
  for (const acl of result.acls) {
    if (typeof acl === 'object' && acl !== null && 'adAccount' in acl) {
      const a = acl.adAccount
      if (typeof a === 'object' && a !== null && 'id' in a && (typeof a.id === 'number' || typeof a.id === 'string')) return String(a.id)
    }
  }
  return undefined
}

export async function ads(method: string, path: string, data?: unknown): Promise<{ status: number; json: unknown }> {
  const { token } = await session()
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  if (!NO_CONTEXT.some((re) => re.test(path))) headers['X-AP-Context'] = `adAccountId=${await accountId()}`
  const res = await fetch(path.startsWith('http') ? path : `${API}${path}`, {
    method,
    headers,
    body: data === undefined ? undefined : JSON.stringify(data),
  })
  const text = await res.text()
  let json: unknown = null
  try {
    json = text.length > 0 ? JSON.parse(text) : null
  } catch {
    json = text
  }
  return { status: res.status, json }
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name)
  if (i < 0) return undefined
  const v = args[i + 1]
  args.splice(i, 2)
  return v
}

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  const usage = 'usage: bun store/ads/ads.ts me | acls | eligibility | <GET|POST|PUT|DELETE> <path> [--data <json> | --file <json file>]'
  if (args.length === 0 || args[0] === '--help') {
    console.log(usage)
    return args.length === 0 ? 2 : 0
  }
  const data = flag(args, '--data')
  const file = flag(args, '--file')
  let [method, path] = args
  let body: unknown = file !== undefined ? JSON.parse(readFileSync(file, 'utf8')) : data !== undefined ? JSON.parse(data) : undefined
  if (method === 'me' || method === 'acls') [method, path] = ['GET', `/v1/${method}`]
  else if (method === 'eligibility') {
    ;[method, path] = ['POST', '/v1/eligibilities/apps/query']
    body = { filters: [{ field: 'adamId', operator: 'EQUALS', value: Number(ADAM_ID) }] }
  }
  if (!method || !path) {
    console.error(usage)
    return 2
  }
  try {
    const { status, json } = await ads(method.toUpperCase(), path, body)
    console.log(JSON.stringify(json, null, 2))
    if (status >= 300) {
      console.error(`Apple Ads ${method.toUpperCase()} ${path}: HTTP ${status}`)
      return 1
    }
    return 0
  } catch (e) {
    if (e instanceof SetupError) {
      console.error(e.message)
      return 2
    }
    throw e
  }
}

if (import.meta.main) process.exit(await main())
