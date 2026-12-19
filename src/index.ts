// Siki site plugin for 明和水産 (meiwasuisan.com).
//
//   https://<host>/<board>/                     → board <board> on <host> (e.g. bbs68.meiwasuisan.com)
//   https://<host>/<board>/<threadkey>/         → thread <threadkey>
//   https://<host>/<board>/<threadkey>/#R<num>  → post <num>
//   https://<host>/<board>/<threadkey>/<num>    → post <num>
//
// Board and thread keys match the built-in interpreter (host, board directory, numeric
// Unix-second thread key), so logs stored by the built-in interpreter continue directly.
//
// Writing uses the site's /bin/bbs.php endpoint (multipart/form-data) with a passkey
// read from the thread page (reply) or new-thread form (createThread) and the user's
// delete password (delkey, 4-12 ASCII alphanumerics).

import type {
  BoardInfo, BoardMenuCategory, BoardRef, FetchResult, MultipartPart, Post, PostContext, PostDraft, PostResult,
  SiteContext, SitePlugin, SiteRef, ThreadDraft, ThreadFetchOptions, ThreadPage, ThreadRef, ThreadRow,
} from '@romtenma/siki-site-plugin-sdk'

const NONAME = '名無しさん'
const DEFAULT_THREAD_LIMIT = 1001

const BOARD_HOST_RE = /^[a-z0-9][a-z0-9-]*\.meiwasuisan\.com$/i
const IGNORED_HOSTS = new Set(['www.meiwasuisan.com', 'kote.meiwasuisan.com'])
const BOARD_RE = /^[A-Za-z0-9_]{1,64}$/
const RESERVED_BOARDS = new Set(['bin', 'img', 'images', 'common', 'frame', 'info', 'contact', 'accessrank', 'cgi-bin'])
const KEY_RE = /^\d{1,12}$/
const DELKEY_RE = /^[A-Za-z0-9]{4,12}$/

const isBoardHost = (host: string) => {
  const lower = host.toLowerCase()
  return BOARD_HOST_RE.test(lower) && !IGNORED_HOSTS.has(lower)
}

const boardOk = (ref: { host: string, board: string }) =>
  isBoardHost(ref.host) && BOARD_RE.test(ref.board) && !RESERVED_BOARDS.has(ref.board.toLowerCase())

const threadOk = (ref: ThreadRef) => boardOk(ref) && KEY_RE.test(ref.threadkey)

export const SITE_ORIGIN = 'https://www.meiwasuisan.com'
export const originOf = (host: string) => `https://${host.toLowerCase()}`
export const boardUrl = (host: string, board: string) => `${originOf(host)}/${board}/`
export const settingUrl = (host: string, board: string) => `${originOf(host)}/${board}/SETTING.TXT`
export const subjectUrl = (host: string, board: string) => `${originOf(host)}/${board}/subject.txt`
export const threadUrl = (host: string, board: string, key: string, res?: number) =>
  `${originOf(host)}/${board}/${key}/${res && Number.isInteger(res) && res >= 1 ? `#R${res}` : ''}`
export const bbsPostUrl = (host: string) => `${originOf(host)}/bin/bbs.php`

const decodeEntities = (s: string) => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')

export const plainText = (html: string) =>
  decodeEntities(html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, ''))
    .replace(/[ \t\r\n\f\v]+/g, ' ')
    .replace(/^ | $/g, '')

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']
const pad = (n: number) => String(n).padStart(2, '0')

/** Parses "2026/12/14(月) 15:27:50" as Japan time (UTC+9). */
export function siteTime(text: string): { ms: number, text: string } | undefined {
  const m = text.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\(([^)]*)\))?\s+(\d{1,2}):(\d{2}):(\d{2})/)
  if (!m) return
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[5])
  const min = Number(m[6])
  const sec = Number(m[7])
  const ms = Date.UTC(year, month - 1, day, hour - 9, min, sec)
  const jst = new Date(ms + 9 * 3600_000)
  const dow = m[4] || WEEKDAYS[jst.getUTCDay()]
  return {
    ms,
    text: `${year}/${pad(month)}/${pad(day)}(${dow}) ${pad(hour)}:${pad(min)}:${pad(sec)}`,
  }
}

/** End index after the matching closing tag of a nested element starting at `start`. */
export function elementEnd(html: string, start: number, tag: string): number {
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi')
  re.lastIndex = start
  let depth = 0
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1
    if (depth === 0) return re.lastIndex
  }
  return html.length
}

function innerOf(html: string, open: RegExp, tag: string): string | undefined {
  const m = open.exec(html)
  if (!m) return
  const end = elementEnd(html, m.index, tag)
  return html.slice(m.index + m[0].length, end).replace(new RegExp(`</${tag}>\\s*$`, 'i'), '')
}

function normalizeUrl(raw: string | undefined, base: string): string | undefined {
  if (!raw) return
  const cleaned = decodeEntities(raw.trim()).replace(/^['"]|['"]$/g, '')
  if (!cleaned) return
  try {
    const u = new URL(cleaned, base)
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href
  } catch { /* ignore */ }
}

/** Parses SETTING.TXT into key-value pairs. */
export function parseSettingTxt(text: string): Record<string, string> {
  const map: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const idx = line.indexOf('=')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    const value = line.slice(idx + 1).trim()
    if (key) map[key] = value
  }
  return map
}

/** Parses subject.txt into ThreadRow items. */
export function parseSubjectTxt(text: string, base: string): ThreadRow[] {
  const rows: ThreadRow[] = []
  const seen = new Set<string>()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const cols = line.split('<>')
    if (cols.length < 2) continue
    const keyMatch = cols[0].trim().match(/^(\d{1,12})\.dat$/i)
    if (!keyMatch) continue
    const threadkey = keyMatch[1]
    if (seen.has(threadkey)) continue

    const titleRaw = cols[1]
    const countMatch = titleRaw.match(/^(.*?)\s*\((\d+)\)\s*$/)
    const title = decodeEntities((countMatch ? countMatch[1] : titleRaw).trim())
    if (!title) continue
    // subject.txt counts replies excluding post 1; add 1 as the built-in interpreter did.
    const resCount = countMatch ? Number(countMatch[2]) + 1 : 1

    seen.add(threadkey)
    const row: ThreadRow = {
      threadkey,
      title,
      resCount,
      createdAt: Number(threadkey) * 1000,
    }
    if (cols[2] && /^\d+$/.test(cols[2].trim())) {
      row.updatedAt = Number(cols[2].trim()) * 1000
    }
    if (cols[3]) {
      const thumbRaw = cols[3].split('\t')[0]?.trim()
      const thumb = normalizeUrl(thumbRaw, base)
      if (thumb) row.thumbnail = thumb
    }
    rows.push(row)
  }
  return rows
}

/** Extracts an input field value by name from HTML. */
export function extractInputValue(html: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`<input\\b[^>]*>`, 'gi')
  const nameRe = new RegExp(`\\bname=["']?${escaped}["']?(?=[\\s/>])`, 'i')
  for (const m of html.matchAll(re)) {
    const tag = m[0]
    if (!nameRe.test(tag)) continue
    const val = tag.match(/\bvalue=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
    if (val) return decodeEntities(val[1] ?? val[2] ?? val[3] ?? '')
    return ''
  }
}

/** Formats a .message block's HTML into Siki's dat HTML. */
export function formatBody(rawHtml: string, origin: string): string {
  let body = rawHtml.replace(/<!--[\s\S]*?-->/g, '').replace(/\r?\n/g, '')
  // Drop scripts, funcicon (betsumado/gensun icons), and trailing reply-button <p>/<div> blocks.
  body = body.replace(/<script\b[\s\S]*?<\/script>/gi, '')
  body = body.replace(/<div\b[^>]*>[\s\S]*?<\/div>/gi, '')
  body = body.replace(/<p\b[^>]*>[\s\S]*?<\/p>/gi, '')

  // YouTube embed link: <a href="//www.youtube.com/watch?v=...">[YouTubeで再生]<br><img ...></a>
  body = body.replace(
    /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>[\s\S]*?\[YouTubeで再生\][\s\S]*?<\/a>/gi,
    (_, href: string) => {
      const u = normalizeUrl(href, origin)
      return u ? `${u}<br>` : ''
    },
  )

  // External redirector link: <a href="//link2.in/jump?https://...">...</a>
  body = body.replace(
    /<a\b[^>]*\bhref=["'][^"']*\?(https?:\/\/[^"']+)["'][^>]*>[\s\S]*?<\/a>/gi,
    (_, target: string) => `<br>${decodeEntities(target)}`,
  )

  // Image viewer link -> direct full-size image URL (preserves original extension such as .png).
  body = body.replace(
    /<a\b[^>]*\bhref=["'](?:https?:)?\/\/([^/"']+\.meiwasuisan\.com)\/img\d*\/(\w+)\/([^"']+)["'][^>]*>[\s\S]*?<\/a>/gi,
    'https://$1/$2/img/$3<br>',
  )

  // Reply anchor links: <a href="/news/1797227447/2" ...>&gt;&gt;2</a>
  body = body.replace(
    /<a\b[^>]*\bhref=["'][^"']*\/\d+\/\d+["'][^>]*>\s*(?:&gt;&gt;|>>)(\d+)\s*<\/a>/gi,
    '&gt;&gt;$1',
  )

  // Remaining <img> tags (e.g. post 1 main image in img4/).
  body = body.replace(
    /<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi,
    (_, src: string) => {
      if (/\/images\/(?:gensun|betsumado)\.gif\b/i.test(src)) return ''
      const u = normalizeUrl(src, origin)
      if (!u) return ''
      // Rewrite resized image paths (/<board>/img4/<file>) to full-size (/<board>/img/<file>).
      const full = u.replace(/^(https?:\/\/[^/]+\.meiwasuisan\.com\/\w+\/)img\d+\/([^/?#]+)$/i, '$1img/$2')
      return `${full}<br>`
    },
  )

  // Any leftover <a> tags: unwrap to their href if external, otherwise text.
  body = body.replace(
    /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_, href: string, inner: string) => {
      const text = plainText(inner)
      if (/^>>\d+$/.test(text)) return `&gt;&gt;${text.slice(2)}`
      const u = normalizeUrl(href, origin)
      return u ?? text
    },
  )

  // Normalize <br> tags and plain >>N anchors.
  body = body.replace(/<br\b[^>]*>/gi, '<br>')
  body = body.replace(/>>(\d+)/g, '&gt;&gt;$1')
  body = body.replace(/^(?:\s*<br>\s*)+/, '')
  body = body.replace(/(?:\s*<br>\s*)+$/, '')
  return body.trim()
}

export type ParsedThread = {
  title?: string
  posts: Post[]
  hasForm: boolean
  notFound: boolean
  passkey?: string
  time?: string
}

/** Parses a meiwasuisan thread HTML page. */
export function parseThreadPage(html: string, origin: string): ParsedThread {
  const pageTitle = html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? ''
  if (pageTitle.includes('そんな板orスレッドないです')) {
    return { posts: [], hasForm: false, notFound: true }
  }

  const titleInner = innerOf(html, /<[a-z0-9]+\b[^>]*\bid=["']threadtitle["'][^>]*>/i, 'h1')
    ?? html.match(/\bid=["']threadtitle["'][^>]*>([\s\S]*?)<\/h[1-6]>/i)?.[1]
  const title = titleInner ? plainText(titleInner) : undefined

  const rawPosts = new Map<number, Post>()
  const open = /<div\b[^>]*\bclass=["'][^"']*\bthreadline\b[^"']*["'][^>]*>/gi
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const end = elementEnd(html, m.index, 'div')
    const block = html.slice(m.index, end)
    open.lastIndex = end

    const resnoText = block.match(/<span\b[^>]*\bclass=["'][^"']*\bresno\b[^"']*["'][^>]*>\s*(\d+)\s*<\/span>/i)?.[1]
    if (!resnoText) continue
    const num = Number(resnoText)
    if (!Number.isInteger(num) || num < 1) continue

    const restimeRaw = block.match(/<span\b[^>]*\bclass=["'][^"']*\brestime\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? ''
    const restime = plainText(restimeRaw)
    const parsedTime = siteTime(restime)
    const idMatch = restime.match(/\bID:(\S+)/)

    const nameRaw = block.match(/<span\b[^>]*\bclass=["'][^"']*\bresname\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1]
    const name = nameRaw ? escapeHtml(plainText(nameRaw)) : ''

    const messageHtml = innerOf(block, /<div\b[^>]*\bclass=["'][^"']*\bmessage\b[^"']*["'][^>]*>/i, 'div') ?? ''
    const post: Post = {
      num,
      name,
      body: formatBody(messageHtml, origin),
    }
    if (parsedTime) {
      post.postedAt = parsedTime.ms
      post.dateText = parsedTime.text
    } else if (restime) {
      post.dateText = idMatch ? restime.replace(/\s*\bID:\S+/, '').trim() : restime
    }
    if (idMatch) post.id = idMatch[1]
    rawPosts.set(num, post)
  }

  const posts: Post[] = []
  if (rawPosts.size > 0) {
    const maxNum = Math.max(...rawPosts.keys())
    for (let n = 1; n <= maxNum; n++) {
      posts.push(rawPosts.get(n) ?? { num: n, name: '', body: 'none', deleted: true })
    }
  }

  const hasForm = /<form\b[^>]*\bid=["']commentform["'][^>]*>/i.test(html)
    || /<form\b[^>]*\baction=["'][^"']*\/bin\/bbs\.php["'][^>]*>/i.test(html)
  const passkey = extractInputValue(html, 'passkey') || undefined
  const time = extractInputValue(html, 'time') || undefined

  return {
    title: title || undefined,
    posts,
    hasForm,
    notFound: posts.length === 0,
    passkey,
    time,
  }
}

/** Interprets /bin/bbs.php's HTML response into a PostResult. */
export function parsePostResponse(res: FetchResult, host: string, board: string, isNewThread = false): PostResult {
  const html = res.text ?? ''
  const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i)
  const title = titleMatch ? plainText(titleMatch[1]) : ''

  const extractThreadRef = (): ThreadRef | undefined => {
    const candidates = [res.url, html]
    const escapedBoard = board.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`/${escapedBoard}/(\\d{1,12})(?:/|["'#?\\s]|$)`)
    for (const src of candidates) {
      const m = src?.match(re)
      if (m) return { type: 'thread', host, board, threadkey: m[1] }
    }
  }

  if (/書き(?:こ|込)み(?:ました。?|終了|完了)/.test(title) || /書きこみが終わりました。/.test(html)) {
    const thread = isNewThread ? extractThreadRef() : undefined
    return { status: 'posted', ...(thread ? { thread } : {}) }
  }

  // Redirect back to the thread page on success.
  if (res.status >= 200 && res.status < 400 && res.url) {
    try {
      const u = new URL(res.url)
      if (u.hostname.toLowerCase() === host.toLowerCase()) {
        const escapedBoard = board.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const m = u.pathname.match(new RegExp(`^/${escapedBoard}/(\\d{1,12})/?$`))
        if (m) {
          return {
            status: 'posted',
            ...(isNewThread ? { thread: { type: 'thread', host, board, threadkey: m[1] } } : {}),
          }
        }
      }
    } catch { /* ignore */ }
  }

  if (/書き込み確認/.test(title)) {
    const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)
    const msg = plainText(bodyMatch ? bodyMatch[1] : html).slice(0, 500)
    return { status: 'confirm', message: msg || '書き込み確認を求められました' }
  }

  const boldErr = html.match(/<b\b[^>]*>\s*(?:ＥＲＲＯＲ：|ERROR:)\s*([\s\S]*?)<\/b>/i)?.[1]
  if (boldErr) {
    const msg = plainText(boldErr)
    if (msg) return { status: 'error', message: msg }
  }
  if (/^ERROR/i.test(title)) {
    return { status: 'error', message: title }
  }

  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)
  const msg = plainText(bodyMatch ? bodyMatch[1] : html).slice(0, 500)
  return { status: 'error', message: msg || `書き込めませんでした（HTTP ${res.status}）` }
}

function validateDeletePassword(raw: string | undefined): string | PostResult {
  const delkey = (raw ?? '').trim()
  if (!delkey) {
    return { status: 'error', message: '削除キーを入力してください（投稿フォームの鍵アイコンから半角英数4〜12文字を設定します）' }
  }
  if (!DELKEY_RE.test(delkey)) {
    return { status: 'error', message: '削除キーは半角英数4〜12文字で入力してください' }
  }
  return delkey
}

const SKIP_CATEGORIES = new Set(['新着ダイジェスト', '掲示板カテゴリー', 'サイトについて', '明和水産'])

/** Extracts categorized board links from www.meiwasuisan.com's top page HTML. */
export function parseBoardMenu(html: string): BoardMenuCategory[] {
  const categories: BoardMenuCategory[] = []
  const byCategory = new Map<string, BoardMenuCategory>()
  const seen = new Set<string>()
  let current = '明和水産'

  const tokenRe = /<(h[1-6]|dt|b)\b[^>]*>([\s\S]*?)<\/\1>|<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  for (let m = tokenRe.exec(html); m; m = tokenRe.exec(html)) {
    if (m[1]) {
      if (/<a\b/i.test(m[2])) continue
      const label = plainText(m[2])
      if (label && !SKIP_CATEGORIES.has(label)) current = label
      continue
    }
    const href = decodeEntities(m[3]).trim()
    let parsed: URL
    try { parsed = new URL(href, `${SITE_ORIGIN}/`) } catch { continue }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue
    const host = parsed.hostname.toLowerCase()
    const bm = parsed.pathname.match(/^\/([A-Za-z0-9_]{1,64})\/?$/)
    if (!bm) continue
    const board = bm[1]
    if (!boardOk({ host, board })) continue
    const url = boardUrl(host, board)
    if (seen.has(url)) continue
    seen.add(url)
    const title = plainText(m[4]).replace(/^[>＞・\s]+/, '').trim()
    if (!title) continue
    let group = byCategory.get(current)
    if (!group) {
      group = { category: current, boards: [] }
      byCategory.set(current, group)
      categories.push(group)
    }
    group.boards.push({ title, url })
  }
  return categories
}

const plugin: SitePlugin = {
  resolveUrl(url: URL): SiteRef | null {
    const host = url.hostname.toLowerCase()
    if (!isBoardHost(host)) return null
    const p = url.pathname

    // Thread URL: /<board>/<threadkey>/, /<board>/<threadkey>/#R<n>, /<board>/<threadkey>/<n>, /<board>/<threadkey>/l50, /<board>/<threadkey>/1-100
    const threadMatch = p.match(/^\/([A-Za-z0-9_]{1,64})\/(\d{1,12})(?:\/(\d+|l\d+|\d*-\d*)?)?\/?$/i)
    if (threadMatch) {
      const [, board, threadkey, suffix] = threadMatch
      if (RESERVED_BOARDS.has(board.toLowerCase())) return null
      const hashRes = url.hash.match(/^#R(\d+)$/i)?.[1]
      const pathRes = suffix && /^\d+$/.test(suffix) ? suffix : undefined
      const resStr = hashRes ?? pathRes
      const resNum = resStr ? Number(resStr) : undefined
      return {
        type: 'thread',
        host,
        board,
        threadkey,
        ...(resNum && Number.isInteger(resNum) && resNum >= 1 ? { res: resNum } : {}),
      }
    }

    // Board URL: /<board>/
    const boardMatch = p.match(/^\/([A-Za-z0-9_]{1,64})\/?$/)
    if (boardMatch) {
      const board = boardMatch[1]
      if (RESERVED_BOARDS.has(board.toLowerCase())) return null
      return { type: 'board', host, board }
    }

    return null
  },

  buildUrl(ref: SiteRef): string {
    if (ref.type === 'board') return boardUrl(ref.host, ref.board)
    return threadUrl(ref.host, ref.board, ref.threadkey, ref.res)
  },

  async getBoards(ctx: SiteContext): Promise<BoardMenuCategory[]> {
    const res = await ctx.fetch(`${SITE_ORIGIN}/`, { encoding: 'auto' })
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`)
    return parseBoardMenu(res.text)
  },

  async getBoardInfo(ref: BoardRef, ctx: SiteContext): Promise<BoardInfo> {
    if (!boardOk(ref)) throw ctx.errors.notFound(`no board ${ref.board}`)
    try {
      const res = await ctx.fetch(settingUrl(ref.host, ref.board))
      if (res.status === 200 && res.text && !/^\s*</.test(res.text)) {
        const setting = parseSettingTxt(res.text)
        return {
          title: setting.BBS_TITLE || ref.board,
          noname: setting.BBS_NONAME_NAME || NONAME,
          threadLimit: DEFAULT_THREAD_LIMIT,
        }
      }
    } catch (e) {
      ctx.log.warn(`getBoardInfo failed for ${ref.host}/${ref.board}: ${e instanceof Error ? e.message : e}`)
    }
    return { title: ref.board, noname: NONAME, threadLimit: DEFAULT_THREAD_LIMIT }
  },

  async getThreadList(ref: BoardRef, ctx: SiteContext): Promise<ThreadRow[]> {
    if (!boardOk(ref)) throw ctx.errors.notFound(`no board ${ref.board}`)
    const res = await ctx.fetch(subjectUrl(ref.host, ref.board))
    if (res.status === 404 || res.status === 410) throw ctx.errors.notFound()
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`)
    if (/^\s*</.test(res.text) && res.text.includes('そんな板orスレッドないです')) {
      throw ctx.errors.notFound()
    }
    return parseSubjectTxt(res.text, originOf(ref.host))
  },

  async getThread(ref: ThreadRef, opts: ThreadFetchOptions, ctx: SiteContext): Promise<ThreadPage> {
    if (!threadOk(ref)) throw ctx.errors.notFound()
    const res = await ctx.fetch(threadUrl(ref.host, ref.board, ref.threadkey))
    if (res.status === 404 || res.status === 410) {
      throw opts.knownCount > 0 ? ctx.errors.gone() : ctx.errors.notFound()
    }
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`)

    const parsed = parseThreadPage(res.text, originOf(ref.host))
    if (parsed.notFound) {
      throw opts.knownCount > 0 ? ctx.errors.gone() : ctx.errors.notFound()
    }
    const page: ThreadPage = {
      posts: parsed.posts,
      ...(parsed.title ? { title: parsed.title } : {}),
      ...(!parsed.hasForm ? { archived: true } : {}),
    }
    return page
  },

  post: {
    async reply(ref: ThreadRef, draft: PostDraft, ctx: PostContext): Promise<PostResult> {
      if (!threadOk(ref)) return { status: 'error', message: 'スレッドの URL が正しくありません' }
      const delkey = validateDeletePassword(draft.deletePassword)
      if (typeof delkey !== 'string') return delkey

      const pageUrl = threadUrl(ref.host, ref.board, ref.threadkey)
      const pageRes = await ctx.fetch(pageUrl)
      if (pageRes.status !== 200) {
        return { status: 'error', message: `スレッドのフォームを取得できませんでした（HTTP ${pageRes.status}）` }
      }
      const passkey = extractInputValue(pageRes.text, 'passkey')
      if (!passkey) {
        return { status: 'error', message: '書き込み用の passkey を取得できませんでした（このスレッドには書き込めない可能性があります）' }
      }
      const time = extractInputValue(pageRes.text, 'time') || String(Math.floor(Date.now() / 1000) - 60)
      const isSage = draft.mail.trim().toLowerCase() === 'sage'

      const parts: MultipartPart[] = [
        { name: 'bbs', value: ref.board },
        { name: 'key', value: ref.threadkey },
        { name: 'passkey', value: passkey },
        { name: 'time', value: time },
        { name: 'FROM', value: draft.name },
        { name: 'mail', value: draft.mail },
        { name: 'delkey', value: delkey },
        { name: 'MESSAGE', value: draft.message },
        { name: 'sage', value: isSage ? 'on' : '' },
      ]
      const file = draft.files?.[0]
      if (file) {
        parts.push({ name: 'media', value: 'image' }, { name: 'file', file })
      }

      const res = await ctx.send(bbsPostUrl(ref.host), {
        method: 'POST',
        headers: { referer: pageUrl, origin: originOf(ref.host) },
        body: parts,
      })
      return parsePostResponse(res, ref.host, ref.board, false)
    },

    async createThread(ref: BoardRef, draft: ThreadDraft, ctx: PostContext): Promise<PostResult> {
      if (!boardOk(ref)) return { status: 'error', message: '板の URL が正しくありません' }
      if (!draft.subject.trim()) return { status: 'error', message: 'スレッドタイトルを入力してください' }
      const delkey = validateDeletePassword(draft.deletePassword)
      if (typeof delkey !== 'string') return delkey

      const postUrl = bbsPostUrl(ref.host)
      const refererBoard = boardUrl(ref.host, ref.board)
      const formRes = await ctx.send(postUrl, {
        method: 'POST',
        headers: { referer: refererBoard, origin: originOf(ref.host) },
        body: { bbs: ref.board, new: 'thread' },
      })
      if (formRes.status !== 200) {
        return { status: 'error', message: `スレッド作成フォームを取得できませんでした（HTTP ${formRes.status}）` }
      }
      const passkey = extractInputValue(formRes.text, 'passkey')
      if (!passkey) {
        return { status: 'error', message: 'スレッド作成用の passkey を取得できませんでした' }
      }
      const time = extractInputValue(formRes.text, 'time') || String(Math.floor(Date.now() / 1000) - 60)
      const forceId = extractInputValue(formRes.text, 'force_id')

      const parts: MultipartPart[] = [
        { name: 'bbs', value: ref.board },
        { name: 'passkey', value: passkey },
        { name: 'time', value: time },
        { name: 'newthread', value: '1' },
        { name: 'duration', value: '0' },
        { name: 'subtitle', value: '' },
        { name: 'subject', value: draft.subject },
        { name: 'FROM', value: draft.name },
        { name: 'mail', value: draft.mail },
        { name: 'delkey', value: delkey },
        { name: 'MESSAGE', value: draft.message },
      ]
      if (forceId) parts.push({ name: 'force_id', value: forceId })
      const file = draft.files?.[0]
      if (file) {
        parts.push({ name: 'media', value: 'image' }, { name: 'file', file })
      }

      const res = await ctx.send(postUrl, {
        method: 'POST',
        headers: { referer: postUrl, origin: originOf(ref.host) },
        body: parts,
      })
      return parsePostResponse(res, ref.host, ref.board, true)
    },
  },
}

export default plugin
