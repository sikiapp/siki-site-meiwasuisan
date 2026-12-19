import assert from 'node:assert/strict'
import test from 'node:test'
import { resolve } from 'node:path'

import { sitePluginErrorCode } from '@romtenma/siki-site-plugin-sdk'
import {
  createTestContext, readManifest, runCreateThread, runReply, runResolveUrl, runThread, runThreadList,
} from '@romtenma/siki-site-plugin-sdk/testing'
import plugin, { boardUrl, formatBody, parseBoardMenu, parsePostResponse, parseSubjectTxt, parseThreadPage, SITE_ORIGIN } from '../src/index'

const ROOT = resolve(__dirname, '..')
const DOMAINS = ['meiwasuisan.com']
const HOST = 'bbs68.meiwasuisan.com'
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])

const SETTING_TXT = [
  'BBS_TITLE=ニュース速報',
  'BASEURL=https://bbs68.meiwasuisan.com',
  'BBS_NONAME_NAME=名無しさん',
  'MAX_BYTES=8388608',
].join('\n')

const SUBJECT_TXT = [
  '1797152326.dat<>テスト&amp;ニュース (31)<>1797246312<>https://bbs68.meiwasuisan.com/news/img4/17971523260001.jpg\t640\t461\thttps://bbs68.meiwasuisan.com/news/img2/17971523260001.jpg\t152\t109',
  '1797227447.dat<>2026年の漢字 (9)<>1797243917<>https://bbs68.meiwasuisan.com/news/img4/17972274470001.png\t640\t426',
].join('\n')

const THREAD_HTML = `<!DOCTYPE html>
<html>
<head><title>2026年の漢字 - 明和水産</title></head>
<body>
<h1 id="threadtitle"><span>2026年の漢字</span></h1>
<div id="threadarticle">
  <div id="R1" class="threadline">
    <div class="messid"><a name="#1"></a><span class="resno">001</span> <span class="restime"> 2026/12/14(月) 15:00:00 ID:FirstId123 </span></div>
    <div class="message">
      本文1行目<br />
      <a href="//link2.in/jump?https://example.com/article?a=1" target="_blank">https://example.com/...</a><br clear="all">
      <img src="https://bbs68.meiwasuisan.com/news/img4/17972274470001.png" width="640" height="426"><br />
      <div class="funcicon">
        <script>document.write('x')</script>
        <a href="https://bbs68.meiwasuisan.com/img/news/17972274470001.png"><img src="//www.meiwasuisan.com/images/gensun.gif"></a>
      </div>
      <p><a href="#commentform" class="henshin" id="&gt;&gt;1">返信する</a></p>
    </div>
  </div>
  <div id="R3" class="threadline">
    <div class="messid"><a name="#3"></a><span class="resno">003</span> <span class="restime"> 2026/12/14(月) 15:27:50 ID:SecondId99 </span></div>
    <div class="message">
      <a href="//www.youtube.com/watch?v=4RXeceRIeBU" target="_blank"><font size="2">[YouTubeで再生]</font><br /><img src="https://bbs68.meiwasuisan.com/news/img2/17972274470003.jpg" class="thumb" /></a>動画コメント<br clear="all" />
      <p><a href="#commentform" class="henshin" id="&gt;&gt;3">返信する</a></p>
    </div>
  </div>
  <div id="R4" class="threadline">
    <div class="messid"><a name="#4"></a><span class="resno">004</span> <span class="restime"> 2026/12/14(月) 15:41:00 ID:ThirdId001 </span></div>
    <div class="message">
      <a href="https://bbs68.meiwasuisan.com/img/news/17972274470004.png" target="_blank"><img src="https://bbs68.meiwasuisan.com/news/img2/17972274470004.jpg" class="thumb" /></a><a href="/news/1797227447/1" target="_blank">&gt;&gt;1</a> と >>3<br clear="all" />
      <p><a href="#commentform" class="henshin" id="&gt;&gt;4">返信する</a></p>
    </div>
  </div>
</div>
<form method="post" action="/bin/bbs.php" enctype="multipart/form-data" id="commentform">
  <input type="hidden" name="bbs" value="news">
  <input type="hidden" name="key" value="1797227447">
  <input type="hidden" name="passkey" value="pk-reply-123==" />
  <input type="hidden" name="time" value="1797246836" />
</form>
</body>
</html>`

const NEW_THREAD_FORM_HTML = `<html><body>
<form name="newthread" method="post" action="./bbs.php" enctype="multipart/form-data" id="threadform">
  <input type="hidden" name="force_id" value="on">
  <input type="hidden" name="bbs" value="news">
  <input type="hidden" name="passkey" value="pk-thread-456==">
  <input type="hidden" name="time" value="1797246852">
  <input type="hidden" name="newthread" value="1">
</form>
</body></html>`

test('manifest validates with login, reply, thread, deletePassword and files', () => {
  const { manifest, errors } = readManifest(ROOT)
  assert.deepEqual(errors, [])
  assert.equal(manifest?.id, 'meiwasuisan')
  assert.deepEqual(manifest?.domains, ['meiwasuisan.com'])
  assert.equal(manifest?.login?.[0]?.url, 'https://kote.meiwasuisan.com/login.php')
  assert.equal(manifest?.post?.reply, true)
  assert.equal(manifest?.post?.createThread, true)
  assert.equal(manifest?.post?.deletePassword, true)
  assert.equal(manifest?.post?.files?.maxBytes, 8388608)
})

test('resolveUrl and buildUrl match board, thread and post URLs and ignore non-board hosts/paths', async () => {
  const ctx = createTestContext({ domains: DOMAINS })
  const check = (url: string) => runResolveUrl(plugin, url, ctx, DOMAINS)

  const board = await check('https://bbs68.meiwasuisan.com/news/')
  assert.equal(board.error, undefined)
  assert.deepEqual(board.ref, { type: 'board', host: HOST, board: 'news' })
  assert.equal(plugin.buildUrl(board.ref!), 'https://bbs68.meiwasuisan.com/news/')

  const thread = await check('http://bbs68.meiwasuisan.com/news/1797227447/')
  assert.equal(thread.error, undefined)
  assert.deepEqual(thread.ref, { type: 'thread', host: HOST, board: 'news', threadkey: '1797227447' })
  assert.equal(plugin.buildUrl(thread.ref!), 'https://bbs68.meiwasuisan.com/news/1797227447/')

  const resHash = await check('https://bbs68.meiwasuisan.com/news/1797227447/#R4')
  assert.deepEqual(resHash.ref, { type: 'thread', host: HOST, board: 'news', threadkey: '1797227447', res: 4 })
  assert.equal(plugin.buildUrl(resHash.ref!), 'https://bbs68.meiwasuisan.com/news/1797227447/#R4')

  const resPath = await check('https://bbs68.meiwasuisan.com/news/1797227447/2')
  assert.deepEqual(resPath.ref, { type: 'thread', host: HOST, board: 'news', threadkey: '1797227447', res: 2 })

  const l50 = await check('https://bbs0.meiwasuisan.com/toriaezu/1796535868/l50')
  assert.deepEqual(l50.ref, { type: 'thread', host: 'bbs0.meiwasuisan.com', board: 'toriaezu', threadkey: '1796535868' })

  assert.equal((await check('https://www.meiwasuisan.com/frame/')).ref, null)
  assert.equal((await check('https://kote.meiwasuisan.com/login.php')).ref, null)
  assert.equal((await check('https://bbs68.meiwasuisan.com/bin/bbs.php')).ref, null)
  assert.equal((await check('https://bbs68.meiwasuisan.com/img/news/17972274470001.jpg')).ref, null)
})

test('getBoardInfo and getThreadList read SETTING.TXT and subject.txt with thumbnails and +1 resCount', async () => {
  const ctx = createTestContext({
    domains: DOMAINS,
    routes: {
      'https://bbs68.meiwasuisan.com/news/SETTING.TXT': SETTING_TXT,
      'https://bbs68.meiwasuisan.com/news/subject.txt': SUBJECT_TXT,
    },
  })
  const info = await plugin.getBoardInfo!({ type: 'board', host: HOST, board: 'news' }, ctx)
  assert.deepEqual(info, { title: 'ニュース速報', noname: '名無しさん', threadLimit: 1001 })

  const list = await runThreadList(plugin, { type: 'board', host: HOST, board: 'news' }, ctx)
  assert.deepEqual(list.warnings, [])
  assert.equal(list.rows.length, 2)
  assert.deepEqual(list.rows[0], {
    threadkey: '1797152326',
    title: 'テスト&ニュース',
    resCount: 32,
    createdAt: 1797152326_000,
    updatedAt: 1797246312_000,
    thumbnail: 'https://bbs68.meiwasuisan.com/news/img4/17971523260001.jpg',
  })
  assert.equal(list.rows[1].resCount, 10)
  assert.equal(parseSubjectTxt('', 'https://bbs68.meiwasuisan.com').length, 0)
})

test('getThread parses title, posts, gaps as deleted, full-size images, YouTube and external links', async () => {
  const ctx = createTestContext({
    domains: DOMAINS,
    routes: {
      'https://bbs68.meiwasuisan.com/news/1797227447/': THREAD_HTML,
    },
  })
  const res = await runThread(plugin, { type: 'thread', host: HOST, board: 'news', threadkey: '1797227447' }, ctx)
  assert.deepEqual(res.warnings, [])
  assert.equal(res.page.title, '2026年の漢字')
  assert.equal(res.page.archived, undefined)
  assert.equal(res.page.posts.length, 4)

  // Post 1: external link unwrapped, img4 -> img without double slash, gensun.gif stripped.
  const p1 = res.page.posts[0]
  assert.equal(p1.num, 1)
  assert.equal(p1.id, 'FirstId123')
  assert.equal(p1.dateText, '2026/12/14(月) 15:00:00')
  assert.ok(p1.body.includes('https://example.com/article?a=1'))
  assert.ok(p1.body.includes('https://bbs68.meiwasuisan.com/news/img/17972274470001.png'))
  assert.ok(!p1.body.includes('//img/'))
  assert.ok(!p1.body.includes('gensun.gif'))
  assert.ok(!p1.body.includes('返信する'))

  // Post 2: gap filled as deleted.
  assert.deepEqual(res.page.posts[1], { num: 2, name: '', body: 'none', deleted: true })

  // Post 3: YouTube embed normalized to https.
  assert.equal(res.page.posts[2].body, 'https://www.youtube.com/watch?v=4RXeceRIeBU<br>動画コメント')

  // Post 4: viewer link (/img/news/...png) becomes direct full-size image (/news/img/...png), anchors escaped.
  assert.equal(res.page.posts[3].body, 'https://bbs68.meiwasuisan.com/news/img/17972274470004.png<br>&gt;&gt;1 と &gt;&gt;3')
})

test('getThread treats missing thread page as notFound (new) or gone (stored), and marks form-less thread archived', async () => {
  const missingHtml = '<html><head><title>そんな板orスレッドないです。</title></head><body></body></html>'
  const archivedHtml = THREAD_HTML.replace(/<form[\s\S]*?<\/form>/i, '<p>書き込めないや…</p>')
  const ctx = createTestContext({
    domains: DOMAINS,
    routes: {
      'https://bbs68.meiwasuisan.com/news/9999999999/': missingHtml,
      'https://bbs68.meiwasuisan.com/news/1797227447/': archivedHtml,
    },
  })
  await assert.rejects(
    runThread(plugin, { type: 'thread', host: HOST, board: 'news', threadkey: '9999999999' }, ctx, { knownCount: 0 }),
    (e: unknown) => sitePluginErrorCode(e) === 'not_found',
  )
  await assert.rejects(
    runThread(plugin, { type: 'thread', host: HOST, board: 'news', threadkey: '9999999999' }, ctx, { knownCount: 5 }),
    (e: unknown) => sitePluginErrorCode(e) === 'gone',
  )

  const archived = await runThread(plugin, { type: 'thread', host: HOST, board: 'news', threadkey: '1797227447' }, ctx)
  assert.equal(archived.page.archived, true)
  assert.equal(parseThreadPage(missingHtml, `https://${HOST}`).notFound, true)
})

test('post.reply validates deletePassword, fetches passkey and posts multipart form with optional image', async () => {
  const ctx = createTestContext({
    domains: DOMAINS,
    routes: {
      'https://bbs68.meiwasuisan.com/news/1797227447/': THREAD_HTML,
      'POST https://bbs68.meiwasuisan.com/bin/bbs.php': '<html><head><title>書きこみました。</title></head><body>書きこみが終わりました。</body></html>',
    },
  })
  const ref = { type: 'thread' as const, host: HOST, board: 'news', threadkey: '1797227447' }

  const noKey = await runReply(plugin, ref, ctx, { message: 'テスト本文です' }, DOMAINS)
  assert.equal(noKey.result.status, 'error')
  assert.match(noKey.result.status === 'error' ? noKey.result.message : '', /削除キー/)
  assert.equal(ctx.sends.length, 0)

  const badKey = await runReply(plugin, ref, ctx, { message: 'テスト本文です', deletePassword: 'ab' }, DOMAINS)
  assert.equal(badKey.result.status, 'error')
  assert.equal(ctx.sends.length, 0)

  const ok = await runReply(plugin, ref, ctx, {
    name: 'テスト名',
    mail: 'sage',
    message: 'テスト返信本文',
    deletePassword: 'pass1234',
    files: [{ name: 'pic.png', type: 'image/png', data: PNG }],
  }, DOMAINS)
  assert.deepEqual(ok.warnings, [])
  assert.deepEqual(ok.result, { status: 'posted' })
  assert.equal(ctx.sends.length, 1)
  const sent = ctx.sends[0]
  assert.equal(sent.url, 'https://bbs68.meiwasuisan.com/bin/bbs.php')
  assert.ok(Array.isArray(sent.init.body))
  const map = Object.fromEntries(sent.init.body.map(p => [p.name, 'value' in p ? p.value : p.file]))
  assert.equal(map.bbs, 'news')
  assert.equal(map.key, '1797227447')
  assert.equal(map.passkey, 'pk-reply-123==')
  assert.equal(map.time, '1797246836')
  assert.equal(map.FROM, 'テスト名')
  assert.equal(map.mail, 'sage')
  assert.equal(map.sage, 'on')
  assert.equal(map.delkey, 'pass1234')
  assert.equal(map.MESSAGE, 'テスト返信本文')
  assert.equal(map.media, 'image')
  assert.equal((map.file as any).name, 'pic.png')
})

test('post.createThread fetches form passkey, sends newthread multipart form and returns new thread ref', async () => {
  const ctx = createTestContext({
    domains: DOMAINS,
    routes: {
      'POST https://bbs68.meiwasuisan.com/bin/bbs.php': (_url, init) => {
        if (!('body' in init) || !Array.isArray(init.body)) return NEW_THREAD_FORM_HTML
        return {
          status: 200,
          url: 'https://bbs68.meiwasuisan.com/news/1797250000/',
          text: '<html><head><title>書きこみました。</title></head><body>完了</body></html>',
        }
      },
    },
  })
  const ref = { type: 'board' as const, host: HOST, board: 'news' }
  const ok = await runCreateThread(plugin, ref, ctx, {
    subject: '新しいスレッド',
    name: '',
    mail: '',
    message: 'スレ立て本文テスト',
    deletePassword: 'abcd9999',
    files: [{ name: 'top.png', type: 'image/png', data: PNG }],
  }, DOMAINS)
  assert.deepEqual(ok.warnings, [])
  assert.deepEqual(ok.result, {
    status: 'posted',
    thread: { type: 'thread', host: HOST, board: 'news', threadkey: '1797250000' },
  })
  assert.equal(ctx.sends.length, 2)
  assert.deepEqual(ctx.sends[0].init.body, { bbs: 'news', new: 'thread' })
  const parts = ctx.sends[1].init.body
  assert.ok(Array.isArray(parts))
  const map = Object.fromEntries(parts.map(p => [p.name, 'value' in p ? p.value : p.file]))
  assert.equal(map.bbs, 'news')
  assert.equal(map.passkey, 'pk-thread-456==')
  assert.equal(map.time, '1797246852')
  assert.equal(map.newthread, '1')
  assert.equal(map.duration, '0')
  assert.equal(map.subtitle, '')
  assert.equal(map.subject, '新しいスレッド')
  assert.equal(map.force_id, 'on')
  assert.equal(map.delkey, 'abcd9999')
  assert.equal(map.media, 'image')
})

test('parsePostResponse handles error, confirm and redirect responses', () => {
  const err = parsePostResponse(
    { status: 200, url: 'https://bbs68.meiwasuisan.com/bin/bbs.php', headers: {}, text: '<html><head><title>ＥＲＲＯＲ！</title></head><body><b>ERROR: 削除キーが短すぎます</b></body></html>' },
    HOST, 'news',
  )
  assert.deepEqual(err, { status: 'error', message: '削除キーが短すぎます' })

  const conf = parsePostResponse(
    { status: 200, url: 'https://bbs68.meiwasuisan.com/bin/bbs.php', headers: {}, text: '<html><head><title>書き込み確認</title></head><body>確認してください</body></html>' },
    HOST, 'news',
  )
  assert.deepEqual(conf, { status: 'confirm', message: '確認してください' })

  assert.equal(formatBody('<br>こんにちは<br clear="all">', `https://${HOST}`), 'こんにちは')
})

test('getBoards extracts categorized board links from the top page', async () => {
  const newsUrl = boardUrl(HOST, 'news')
  const gameUrl = boardUrl('bbs156.meiwasuisan.com', 'gamechar')
  const html = [
    '<h2>掲示板カテゴリー</h2>',
    '<h3>ニュース</h3>',
    `<a href="${newsUrl}">&gt; ニュース速報</a>`,
    `<a href="${newsUrl}1797250000/">スレッドリンクは除外</a>`,
    '<h3>ゲーム</h3>',
    `<a href="${gameUrl}">&gt; ゲームキャラ</a>`,
    `<a href="${newsUrl}">重複は除外</a>`,
  ].join('\n')
  assert.deepEqual(parseBoardMenu(html), [
    { category: 'ニュース', boards: [{ title: 'ニュース速報', url: newsUrl }] },
    { category: 'ゲーム', boards: [{ title: 'ゲームキャラ', url: gameUrl }] },
  ])
  const ctx = createTestContext({ domains: DOMAINS, routes: { [`${SITE_ORIGIN}/`]: html } })
  const menu = await plugin.getBoards!(ctx)
  assert.equal(menu.length, 2)
  assert.deepEqual(menu[0].boards, [{ title: 'ニュース速報', url: newsUrl }])
})
