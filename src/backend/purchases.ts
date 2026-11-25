import { bridgeCall, BridgeError } from './bridge'
import { APP_SHELL, NATIVE } from './config'
import { api, ApiError } from './api'
import { refreshDevice } from './device'
import { track } from './track'
import { appStore } from '~/story/store'
import { BRAND } from '../../packages/shared/src/brand'
import { formatUsd, PACKS, packById, type PackId } from '../../packages/shared/src/packs'
import type { AppApi } from '../../packages/shared/src/api'
import type { BridgeOutput } from '../../packages/shared/src/bridge'

/**
 * Minute packs. Native devices buy through StoreKit and the server verifies the signed transaction;
 * the web app sends the parent to the website shop with the device code so the balance lands here on
 * the next refresh. The app never links to the web shop (App Store rules). Prices come from the store when native, else the built-in USD list.
 */

export interface PriceInfo {
  packId: PackId
  localizedPrice: string
}

export async function loadPrices(): Promise<PriceInfo[]> {
  if (NATIVE) {
    try {
      const { products } = await bridgeCall('iap.products', {
        productIds: PACKS.map((p) => p.appleProductId),
      })
      const byProductId = new Map(products.map((p) => [p.productId, p.localizedPrice]))
      return PACKS.map((p) => ({
        packId: p.id,
        localizedPrice: byProductId.get(p.appleProductId) ?? formatUsd(p.priceCents),
      }))
    } catch {
      // fall through to the USD list
    }
  }
  return PACKS.map((p) => ({ packId: p.id, localizedPrice: formatUsd(p.priceCents) }))
}

export type BuyResult =
  | { ok: true; seconds: number; balanceSec: number }
  /** `code`: the bridge or server error code behind a failure, for the purchase event. */
  | { ok: false; reason: 'cancelled' | 'failed' | 'paused' | 'web'; code?: string }

export async function buyPack(id: PackId): Promise<BuyResult> {
  track('purchase', { action: 'start', packId: id, code: NATIVE ? null : 'web' })
  const res = await buy(id)
  if (res.ok) track('purchase', { action: 'success', packId: id, code: null })
  else if (res.reason !== 'web') {
    const action = res.reason === 'cancelled' ? 'cancel' : 'fail'
    track('purchase', { action, packId: id, code: res.code ?? res.reason })
  }
  return res
}

async function buy(id: PackId): Promise<BuyResult> {
  if (!NATIVE) {
    // Inside the app (even with a broken bridge) purchases are StoreKit only: never navigate the
    // WebView to the web shop.
    if (APP_SHELL) return { ok: false, reason: 'failed' }
    window.location.assign(webShopUrl(id))
    return { ok: false, reason: 'web' }
  }
  const pack = packById(id)
  let jws: string
  let transactionId: string
  try {
    const res = await bridgeCall('iap.purchase', { productId: pack.appleProductId })
    jws = res.jws
    transactionId = res.transactionId
  } catch (e) {
    if (e instanceof BridgeError && e.code === 'cancelled') return { ok: false, reason: 'cancelled' }
    return { ok: false, reason: 'failed', code: e instanceof BridgeError ? e.code : 'bridge' }
  }
  try {
    const verify = await api('iap.verify', { jws })
    await bridgeCall('iap.finish', { transactionId })
    await refreshDevice()
    return { ok: true, seconds: verify.seconds, balanceSec: verify.balanceSec }
  } catch (e) {
    if (e instanceof ApiError && e.code === 'paused') return { ok: false, reason: 'paused' }
    const code = e instanceof ApiError || e instanceof BridgeError ? e.code : 'unknown'
    return { ok: false, reason: 'failed', code }
  }
}

/**
 * StoreKit transactions that were paid but never finished (the verify failed on a bad network, or the
 * app died mid-purchase): verify each with the server, then finish it once the server has it (credited
 * now, credited before, or `already_used`). Failures are logged and left for the next launch; this
 * never blocks boot. App only.
 */
export async function finishPendingPurchases(): Promise<void> {
  if (!NATIVE) return
  let pending: BridgeOutput<'iap.pending'>['transactions']
  try {
    pending = (await bridgeCall('iap.pending', {})).transactions
  } catch (e) {
    console.warn('iap.pending failed', e)
    return
  }
  let credited = false
  for (const t of pending) {
    try {
      const res = await api('iap.verify', { jws: t.jws })
      credited ||= res.credited
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'already_used')) {
        console.warn(`iap.verify failed for ${t.transactionId}`, e)
        continue
      }
    }
    try {
      await bridgeCall('iap.finish', { transactionId: t.transactionId })
    } catch (e) {
      console.warn(`iap.finish failed for ${t.transactionId}`, e)
    }
  }
  if (credited) await refreshDevice()
}

export async function restorePurchases(): Promise<{ credited: number; balanceSec: number }> {
  if (!NATIVE) return { credited: 0, balanceSec: appStore.get().balanceSec }
  try {
    const { jws } = await bridgeCall('iap.restore', {})
    const res = await api('iap.restore', { jws })
    await refreshDevice()
    track('restore', { result: res.credited > 0 ? 'ok' : 'none', credited: res.credited })
    return res
  } catch (e) {
    track('restore', { result: 'fail', credited: 0 })
    throw e
  }
}

export async function redeemGift(code: string): Promise<AppApi['gift.redeem']['output']> {
  try {
    const res = await api('gift.redeem', { code })
    await refreshDevice()
    track('gift_redeem', { result: 'ok', code: null })
    return res
  } catch (e) {
    track('gift_redeem', { result: 'fail', code: e instanceof ApiError ? e.code : 'network' })
    throw e
  }
}

/** The website shop with the device code appended so the balance credits this device. */
export function webShopUrl(pack?: PackId): string {
  const { config, deviceCode } = appStore.get()
  const base = config?.shopUrl || `${BRAND.origin}/shop`
  const url = new URL(base)
  if (deviceCode) url.searchParams.set('d', deviceCode)
  if (pack) url.searchParams.set('pack', pack)
  return url.toString()
}

export async function openExternal(url: string): Promise<void> {
  if (NATIVE) {
    await bridgeCall('open.url', { url })
    return
  }
  window.open(url, '_blank', 'noopener')
}
