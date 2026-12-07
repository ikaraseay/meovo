import { randomUUID } from 'node:crypto'
import { fromHtml } from 'hast-util-from-html'

const protectionPath = '/cdn-cgi/l/email-protection#'
const decoderPath = /^\/cdn-cgi\/scripts\/[a-f0-9]+\/cloudflare-static\/email-decode\.min\.js$/

function matchesAddress(token, address) {
  if (typeof token !== 'string' || !/^(?:[a-f0-9]{2}){2,}$/i.test(token)) return false
  const [mask, ...bytes] = Buffer.from(token, 'hex')
  return Buffer.from(bytes.map((byte) => byte ^ mask)).toString('utf8') === address
}

export function readObfuscatedContact(html, addresses) {
  const { children } = fromHtml(html, { fragment: true })
  const decoder = children.find((node) =>
    node.tagName === 'script' && decoderPath.test(node.properties.src),
  )?.properties.src
  if (!decoder) throw new Error('[contact] Cloudflare did not supply its email decoder')

  const links = {}
  for (const [locale, address] of Object.entries(addresses)) {
    const anchor = children.find((node) => node.tagName === 'a' && node.properties.id === locale)
    const href = anchor?.properties.href
    const text = anchor?.children.find((node) => node.tagName === 'span')?.properties.dataCfemail
    if (
      html.includes(address) ||
      typeof href !== 'string' ||
      !href.startsWith(protectionPath) ||
      !matchesAddress(href.slice(protectionPath.length), address) ||
      !matchesAddress(text, address)
    ) {
      throw new Error(`[contact] Cloudflare did not obfuscate the ${locale} address`)
    }
    links[locale] = { href, text }
  }
  return { links, decoder }
}

export async function obfuscateContact(addresses, { accountId, token, bucket, origin, key }) {
  const target = new URL(origin)
  if (target.protocol !== 'https:' || origin !== target.origin) {
    throw new Error('[contact] EMAIL_OBFUSCATION_ORIGIN must be an HTTPS origin without a path')
  }
  for (const [locale, address] of Object.entries(addresses)) {
    if (!/^(zh|en)$/.test(locale) || !/^[^\s@/?#&,<>"'%]+@[^\s@/?#&,<>"'%]+$/u.test(address)) {
      throw new Error(`[contact] Invalid ${locale} contact address`)
    }
  }
  if (!Object.keys(addresses).length) return { links: {}, decoder: null }

  const object = `contact-${randomUUID()}.html`
  const bucketApi = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${encodeURIComponent(bucket)}`
  const auth = { Authorization: `Bearer ${token}` }
  const headers = { 'X-Email-Build-Key': key }
  const request = (url, options) => fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    ...options,
  })
  const readDomain = async (path) => {
    const response = await request(bucketApi + '/domains/' + path, { headers: auth })
    if (!response.ok) throw new Error(`[contact] Could not verify R2 domain configuration (${response.status})`)
    return (await response.json()).result
  }
  const [managed, custom, anonymous, authorized] = await Promise.all([
    readDomain('managed'),
    readDomain('custom'),
    request(new URL(object, target)),
    request(new URL(object, target), { headers }),
  ])
  if (
    managed.enabled !== false ||
    custom.domains.length !== 1 ||
    custom.domains[0].domain !== target.hostname ||
    !custom.domains[0].enabled ||
    anonymous.status !== 403 ||
    authorized.status !== 404
  ) {
    throw new Error('[contact] R2 origin must have one custom domain and deny anonymous access')
  }

  const objectApi = `${bucketApi}/objects/${object}`
  const anchors = Object.entries(addresses).map(([locale, address]) =>
    `<a id="${locale}" href="mailto:${address}">${address}</a>`,
  )
  try {
    const upload = await request(objectApi, {
      method: 'PUT',
      headers: { ...auth, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      body: `<!doctype html><html><body>${anchors.join('')}</body></html>`,
    })
    if (!upload.ok) throw new Error(`[contact] R2 upload failed (${upload.status})`)
    const transformed = await request(new URL(object, target), { headers })
    if (!transformed.ok) throw new Error(`[contact] Cloudflare rewrite request failed (${transformed.status})`)
    return readObfuscatedContact(await transformed.text(), addresses)
  } finally {
    const removal = await request(objectApi, { method: 'DELETE', headers: auth })
    if (!removal.ok && removal.status !== 404) {
      throw new Error(`[contact] Could not remove temporary R2 object ${object} (${removal.status})`)
    }
  }
}
