"use strict"

// Función serverless (Vercel) que intenta extraer el precio y la moneda de
// una página de producto. Es "best-effort": si no puede, la app deja que el
// usuario cargue el precio a mano.

const dns = require("node:dns")
const net = require("node:net")

const MAX_URL_LENGTH = 2048
const MAX_HTML_BYTES = 5 * 1024 * 1024
const MAX_REDIRECTS = 4
const FETCH_TIMEOUT_MS = 6000
const MAX_PRICE = 1e12
const SUPPORTED_CURRENCIES = new Set(["ARS", "USD"])

const REQUEST_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "es-AR,es;q=0.9,en;q=0.8",
    "Accept-Encoding": "gzip, deflate",
    "Cache-Control": "no-cache"
}

const JSON_HEADERS = {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff"
}

// ---------- Respuestas ----------

function json(status, body, headers = {}) {
    return { status, headers: { ...JSON_HEADERS, ...headers }, body }
}

function cacheHeaders(kind) {
    const seconds = kind === "found" ? 1800 : kind === "error" ? 60 : 600
    return { "Cache-Control": `public, s-maxage=${seconds}, stale-while-revalidate=3600` }
}

// ---------- Seguridad de URLs (anti-SSRF) ----------

function isPrivateIp(value) {
    const ip = String(value ?? "").trim().replace(/^\[|\]$/g, "").split("%")[0].toLowerCase()
    if (net.isIPv4(ip)) {
        const parts = ip.split(".").map(Number)
        if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
        const [a, b, c] = parts
        if (a === 0 || a === 10 || a === 127) return true
        if (a === 169 && b === 254) return true
        if (a === 172 && b >= 16 && b <= 31) return true
        if (a === 192 && b === 168) return true
        if (a === 100 && b >= 64 && b <= 127) return true
        if (a === 198 && (b === 18 || b === 19)) return true
        if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
        if (a === 198 && b === 51 && c === 100) return true
        if (a === 203 && b === 0 && c === 113) return true
        if (a >= 224) return true
        return false
    }
    if (net.isIPv6(ip)) {
        if (ip === "::" || ip === "::1") return true
        const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
        if (mapped) return isPrivateIp(mapped[1])
        const hexMapped = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
        if (hexMapped) {
            const hi = parseInt(hexMapped[1], 16)
            const lo = parseInt(hexMapped[2], 16)
            return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
        }
        if (ip.startsWith("fc") || ip.startsWith("fd")) return true // fc00::/7
        if (/^fe[89ab]/.test(ip)) return true // fe80::/10
        if (ip.startsWith("ff")) return true // multicast
        return false
    }
    return true
}

async function isSafeHost(hostname, lookup) {
    const host = String(hostname ?? "").toLowerCase().replace(/\.$/, "")
    if (!host) return "private"
    if (
        host === "localhost"
        || host.endsWith(".localhost")
        || host.endsWith(".local")
        || host.endsWith(".internal")
        || host === "metadata.google.internal"
    ) {
        return "private"
    }
    if (net.isIP(host)) return isPrivateIp(host) ? "private" : "public"

    let records
    try {
        records = await lookup(host, { all: true, verbatim: true })
    } catch {
        return "dns-error"
    }
    if (!Array.isArray(records) || records.length === 0) return "dns-error"
    return records.some((record) => isPrivateIp(record?.address)) ? "private" : "public"
}

async function validateTargetUrl(raw, deps = {}) {
    const value = String(raw ?? "").trim()
    if (!value || value.length > MAX_URL_LENGTH) return { ok: false, reason: "invalid-url", status: 400 }

    let url
    try {
        url = new URL(value)
    } catch {
        return { ok: false, reason: "invalid-url", status: 400 }
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        return { ok: false, reason: "invalid-url", status: 400 }
    }
    if (url.username || url.password) return { ok: false, reason: "blocked", status: 400 }
    if (url.port && url.port !== "80" && url.port !== "443") {
        return { ok: false, reason: "blocked", status: 400 }
    }

    const lookup = deps.lookup ?? dns.promises.lookup
    const hostState = await isSafeHost(url.hostname, lookup)
    if (hostState === "private") return { ok: false, reason: "blocked", status: 400 }
    if (hostState === "dns-error") return { ok: false, reason: "network", status: 200 }

    url.hash = ""
    return { ok: true, url: url.toString() }
}

// ---------- Descarga ----------

function decodeHtml(buffer, contentType) {
    let charset = null
    const headerMatch = /charset\s*=\s*"?([^";\s]+)/i.exec(contentType || "")
    if (headerMatch) charset = headerMatch[1]
    if (!charset) {
        const head = buffer.subarray(0, 2048).toString("latin1")
        const metaMatch = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)
            || /charset\s*=\s*["']?([\w-]+)/i.exec(/<meta[^>]+http-equiv[^>]+content[^>]*>/i.exec(head)?.[0] ?? "")
        if (metaMatch) charset = metaMatch[1]
    }
    try {
        return new TextDecoder(charset || "utf-8").decode(buffer)
    } catch {
        return buffer.toString("utf8")
    }
}

async function readBody(response, maxBytes) {
    if (!response.body || typeof response.body.getReader !== "function") {
        const text = await response.text()
        return Buffer.byteLength(text, "utf8") > maxBytes ? null : text
    }

    const reader = response.body.getReader()
    const chunks = []
    let total = 0
    try {
        while (true) {
            const { done, value } = await reader.read()
            if (done) break
            const chunk = Buffer.from(value)
            total += chunk.length
            if (total > maxBytes) {
                try { await reader.cancel() } catch { /* ignorado */ }
                return null
            }
            chunks.push(chunk)
        }
    } catch {
        try { await reader.cancel() } catch { /* ignorado */ }
        return null
    }
    return decodeHtml(Buffer.concat(chunks), response.headers.get("content-type"))
}

async function fetchPage(startUrl, deps = {}) {
    const fetchImpl = deps.fetchImpl ?? globalThis.fetch
    if (typeof fetchImpl !== "function") return { ok: false, reason: "network" }
    const lookup = deps.lookup
    let current = startUrl
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)

    try {
        for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
            const check = await validateTargetUrl(current, { lookup })
            if (!check.ok) {
                return { ok: false, reason: check.reason === "network" ? "network" : "blocked" }
            }

            let response
            try {
                response = await fetchImpl(check.url, {
                    method: "GET",
                    redirect: "manual",
                    signal: controller.signal,
                    headers: REQUEST_HEADERS
                })
            } catch (error) {
                if (error?.name === "AbortError") return { ok: false, reason: "timeout" }
                return { ok: false, reason: "network" }
            }

            if (response.status >= 300 && response.status < 400) {
                const location = response.headers.get("location")
                try { await response.body?.cancel() } catch { /* ignorado */ }
                if (!location) return { ok: false, reason: "http-error" }
                if (redirects === MAX_REDIRECTS) return { ok: false, reason: "too-many-redirects" }
                try {
                    current = new URL(location, check.url).toString()
                } catch {
                    return { ok: false, reason: "http-error" }
                }
                continue
            }

            if ([401, 403, 407, 429].includes(response.status)) {
                try { await response.body?.cancel() } catch { /* ignorado */ }
                return { ok: false, reason: "blocked" }
            }
            if (response.status < 200 || response.status >= 300) {
                try { await response.body?.cancel() } catch { /* ignorado */ }
                return { ok: false, reason: "http-error" }
            }

            const contentType = response.headers.get("content-type") ?? ""
            if (contentType && !/text\/html|application\/xhtml\+xml/i.test(contentType)) {
                try { await response.body?.cancel() } catch { /* ignorado */ }
                return { ok: false, reason: "not-html" }
            }

            const html = await readBody(response, MAX_HTML_BYTES)
            if (html === null) return { ok: false, reason: "too-large" }
            return { ok: true, html, url: check.url }
        }
        return { ok: false, reason: "too-many-redirects" }
    } finally {
        clearTimeout(timer)
    }
}

// ---------- Parseo de precios ----------

function round2(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100
}

function parsePriceValue(value) {
    if (typeof value === "number") {
        return Number.isFinite(value) && value >= 0 && value <= MAX_PRICE ? round2(value) : null
    }
    if (typeof value !== "string") return null

    const text = decodeEntities(value).replace(/\u00a0/g, " ").trim()
    if (!text || text.includes("-")) return null

    let raw = text.replace(/[^\d.,]/g, "")
    if (!raw) return null

    const hasComma = raw.includes(",")
    const hasDot = raw.includes(".")
    if (hasComma && hasDot) {
        if (raw.lastIndexOf(",") > raw.lastIndexOf(".")) {
            raw = raw.replace(/\./g, "").replace(/,/g, ".")
        } else {
            raw = raw.replace(/,/g, "")
        }
    } else if (hasComma) {
        const parts = raw.split(",")
        if (parts.length > 2) {
            raw = parts.join("")
        } else if (parts[1].length === 3 && /^\d{1,3}$/.test(parts[0])) {
            raw = parts.join("")
        } else {
            raw = raw.replace(/,/g, ".")
        }
    } else if (hasDot) {
        const parts = raw.split(".")
        if (parts.length > 2) {
            raw = parts.join("")
        } else if (parts[1].length === 3 && /^\d{1,3}$/.test(parts[0])) {
            raw = parts.join("")
        }
    }

    const price = Number(raw)
    if (!Number.isFinite(price) || price < 0 || price > MAX_PRICE) return null
    return round2(price)
}

const CURRENCY_ALIASES = {
    "US$": "USD",
    "U$S": "USD",
    "U$D": "USD",
    "USD$": "USD",
    "AR$": "ARS",
    "$AR": "ARS",
    "R$": "BRL",
    "€": "EUR",
    "£": "GBP"
}

function normalizeCurrency(value) {
    if (value == null) return null
    const raw = String(value).trim().toUpperCase()
    if (!raw) return null
    if (/^[A-Z]{3}$/.test(raw)) return raw
    if (CURRENCY_ALIASES[raw]) return CURRENCY_ALIASES[raw]
    if (/PESOS?/.test(raw)) return "ARS"
    if (/D[OÓ]LAR(?:ES)?/.test(raw)) return "USD"
    if (/EUROS?/.test(raw)) return "EUR"
    return null
}

function detectCurrencyFromText(value) {
    if (value == null) return null
    const text = decodeEntities(String(value)).toUpperCase()
    if (/\bUSD\b|US\$|U\$S|U\$D|\bD[OÓ]LAR(?:ES)?\b/.test(text)) return "USD"
    if (/\bARS\b|\bPESOS?\b/.test(text)) return "ARS"
    if (/\bEUR\b|€/.test(text)) return "EUR"
    if (/\bBRL\b|R\$/.test(text)) return "BRL"
    return null
}

// ---------- Parseo de HTML ----------

function safeCodePoint(code) {
    return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ""
}

function decodeEntities(value) {
    const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }
    return String(value)
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => safeCodePoint(Number(dec)))
        .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] ?? match)
}

function getAttr(attrs, name) {
    const pattern = new RegExp(
        `(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`,
        "i"
    )
    const match = String(attrs).match(pattern)
    if (!match) return null
    return decodeEntities(match[2] ?? match[3] ?? match[4] ?? "").trim()
}

function extractMetaMap(html) {
    const map = new Map()
    const metaPattern = /<meta\b([^>]*?)\/?>/gi
    for (const match of html.matchAll(metaPattern)) {
        const attrs = match[1]
        const key = (getAttr(attrs, "property") ?? getAttr(attrs, "name") ?? getAttr(attrs, "itemprop") ?? "").toLowerCase()
        const content = getAttr(attrs, "content")
        if (key && content != null && !map.has(key)) map.set(key, content)
    }
    return map
}

function toArray(value) {
    if (value == null) return []
    return Array.isArray(value) ? value : [value]
}

function candidateFromObject(object, score) {
    if (!object || typeof object !== "object") return null

    let price = parsePriceValue(object.price ?? object.lowPrice)
    let currency = normalizeCurrency(object.priceCurrency ?? object.currency)

    if (price == null) {
        for (const spec of toArray(object.priceSpecification)) {
            const specPrice = parsePriceValue(spec?.price)
            if (specPrice == null) continue
            price = specPrice
            currency = currency ?? normalizeCurrency(spec?.priceCurrency ?? spec?.currency)
            break
        }
    }

    if (price == null || price <= 0) return null
    currency = currency ?? detectCurrencyFromText(object.price ?? object.lowPrice)
    return { price, currency, score }
}

function collectJsonLdCandidates(node, out, counter, context) {
    if (counter.count > 5000 || node == null) return
    if (Array.isArray(node)) {
        for (const item of node) collectJsonLdCandidates(item, out, counter, context)
        return
    }
    if (typeof node !== "object") return
    counter.count++

    const types = toArray(node["@type"]).map((type) => String(type).toLowerCase())
    const isProduct = types.some((type) => type.includes("product"))
    const isOffer = types.some((type) => type.includes("offer"))

    if (isProduct) {
        for (const offer of toArray(node.offers ?? node.offer ?? node.hasVariant)) {
            const candidate = candidateFromObject(offer, 30)
            if (candidate) out.push(candidate)
        }
        const direct = candidateFromObject(node, context?.isOffer ? 15 : 20)
        if (direct) out.push(direct)
    } else if (isOffer) {
        const direct = candidateFromObject(node, 20)
        if (direct) out.push(direct)
    } else if (node.price != null || node.lowPrice != null) {
        const direct = candidateFromObject(node, 10)
        if (direct) out.push(direct)
    }

    for (const value of Object.values(node)) {
        collectJsonLdCandidates(value, out, counter, { isOffer: isOffer || context?.isOffer })
    }
}

function extractJsonLdCandidatesFromHtml(html) {
    const candidates = []
    const counter = { count: 0 }
    const scriptPattern = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi

    for (const match of html.matchAll(scriptPattern)) {
        const type = getAttr(match[1], "type") ?? ""
        if (!/ld\+json/i.test(type)) continue

        let raw = match[2].trim()
        raw = raw.replace(/^\s*<!--/, "").replace(/-->\s*$/, "")
        raw = raw.replace(/^\s*<!\[CDATA\[/, "").replace(/\]\]>\s*$/, "")
        if (!raw) continue

        let parsed
        try {
            parsed = JSON.parse(raw)
        } catch {
            // Algunos sitios escapan entidades dentro del JSON-LD.
            try {
                parsed = JSON.parse(decodeEntities(raw))
            } catch {
                continue
            }
        }
        collectJsonLdCandidates(parsed, candidates, counter, {})
    }
    return candidates
}

function extractPriceFromHtml(html) {
    if (!html || typeof html !== "string") return null

    const meta = extractMetaMap(html)
    const jsonLdCandidates = extractJsonLdCandidatesFromHtml(html)
    const jsonLd = [...jsonLdCandidates].sort((a, b) => b.score - a.score)[0] ?? null

    const metaCurrency = normalizeCurrency(meta.get("product:price:currency"))
        ?? normalizeCurrency(meta.get("og:price:currency"))
        ?? normalizeCurrency(meta.get("product:sale_price:currency"))
        ?? normalizeCurrency(meta.get("og:sale_price:currency"))
        ?? normalizeCurrency(meta.get("pricecurrency"))
        ?? detectCurrencyFromText(meta.get("product:price:amount"))
        ?? detectCurrencyFromText(meta.get("og:price:amount"))
        ?? jsonLd?.currency
        ?? null

    const candidates = []

    const productMeta = parsePriceValue(meta.get("product:price:amount"))
    if (productMeta != null && productMeta > 0) {
        candidates.push({ price: productMeta, currency: metaCurrency, source: "meta" })
    }
    if (jsonLd) {
        candidates.push({ price: jsonLd.price, currency: jsonLd.currency ?? metaCurrency, source: "json-ld" })
    }
    const ogMeta = parsePriceValue(meta.get("og:price:amount"))
    if (ogMeta != null && ogMeta > 0) {
        candidates.push({ price: ogMeta, currency: metaCurrency, source: "meta" })
    }
    const saleMeta = parsePriceValue(meta.get("product:sale_price:amount"))
        ?? parsePriceValue(meta.get("og:sale_price:amount"))
    if (saleMeta != null && saleMeta > 0) {
        candidates.push({ price: saleMeta, currency: metaCurrency, source: "meta" })
    }
    const microdata = parsePriceValue(meta.get("price"))
    if (microdata != null && microdata > 0) {
        candidates.push({
            price: microdata,
            currency: normalizeCurrency(meta.get("pricecurrency")) ?? metaCurrency,
            source: "microdata"
        })
    }

    const chosen = candidates.find((candidate) => candidate.price > 0)
    if (!chosen) return null
    return {
        price: round2(chosen.price),
        currency: chosen.currency ?? null,
        source: chosen.source
    }
}

// ---------- Request ----------

async function processRequest(req, deps = {}) {
    const method = String(req?.method ?? "GET").toUpperCase()
    if (method !== "GET") {
        return json(405, { found: false, reason: "method-not-allowed" }, {
            Allow: "GET",
            "Cache-Control": "no-store"
        })
    }

    let parsed
    try {
        parsed = new URL(String(req?.url ?? ""), "https://app.local")
    } catch {
        return json(400, { found: false, reason: "invalid-url" }, { "Cache-Control": "no-store" })
    }

    const target = parsed.searchParams.get("url")
    if (!target) {
        return json(400, { found: false, reason: "invalid-url" }, { "Cache-Control": "no-store" })
    }

    const validated = await validateTargetUrl(target, deps)
    if (!validated.ok) {
        const headers = validated.status === 200
            ? cacheHeaders("error")
            : { "Cache-Control": "no-store" }
        return json(validated.status, { found: false, reason: validated.reason }, headers)
    }

    let page
    try {
        page = await fetchPage(validated.url, deps)
    } catch (error) {
        console.error("price: error inesperado al descargar", error)
        return json(200, { found: false, reason: "network" }, cacheHeaders("error"))
    }

    if (!page.ok) {
        return json(200, { found: false, reason: page.reason }, cacheHeaders("error"))
    }

    const extracted = extractPriceFromHtml(page.html)
    if (!extracted) {
        return json(200, { found: false, reason: "not-found" }, cacheHeaders("not-found"))
    }

    if (extracted.currency && !SUPPORTED_CURRENCIES.has(extracted.currency)) {
        return json(200, {
            found: false,
            reason: "unsupported-currency",
            currency: extracted.currency,
            price: extracted.price
        }, cacheHeaders("not-found"))
    }

    return json(200, {
        found: true,
        price: extracted.price,
        currency: extracted.currency,
        source: extracted.source
    }, cacheHeaders("found"))
}

async function handler(req, res, deps = {}) {
    let result
    try {
        result = await processRequest(req, deps ?? {})
    } catch (error) {
        console.error("price: error inesperado", error)
        result = json(500, { found: false, reason: "server-error" }, { "Cache-Control": "no-store" })
    }

    res.statusCode = result.status
    for (const [key, value] of Object.entries(result.headers)) {
        res.setHeader(key, value)
    }
    res.end(JSON.stringify(result.body))
}

module.exports = handler
module.exports.processRequest = processRequest
module.exports.extractPriceFromHtml = extractPriceFromHtml
module.exports.parsePriceValue = parsePriceValue
module.exports.normalizeCurrency = normalizeCurrency
module.exports.isPrivateIp = isPrivateIp
module.exports.isSafeHost = isSafeHost
module.exports.validateTargetUrl = validateTargetUrl
