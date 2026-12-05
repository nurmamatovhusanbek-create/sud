import { afterAll, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createOrderPdfLoader, ManualDownloadRequired, NotPdfError, pdfFromUpload, type OrderPdfDeps } from '../order-pdf'
import { CaptchaRefusedError } from '../order-file'

const enc = (s: string) => new TextEncoder().encode(s)
const PDF = enc('%PDF-1.4 hello')
const wrap = (pdf: Uint8Array, name = 'qaror.pdf') => {
  const head = `--B\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\nContent-Length: ${pdf.length}\r\n\r\n`
  return Buffer.concat([Buffer.from(head), Buffer.from(pdf), Buffer.from('\r\n--B--')])
}

function harness(fetchImpl?: (id: string) => Promise<Uint8Array>) {
  const disk = new Map<string, Uint8Array>()
  const log = { fetches: [] as string[], sleeps: [] as number[] }
  let t = 1_000_000
  const deps: OrderPdfDeps = {
    read: async (id) => disk.get(id) ?? null,
    write: async (id, b) => void disk.set(id, b),
    fetch: fetchImpl ? async (id) => (log.fetches.push(id), fetchImpl(id)) : async (id) => (log.fetches.push(id), wrap(PDF)),
    sleep: async (ms) => {
      log.sleeps.push(ms)
      t += ms
    },
    now: () => t,
  }
  return { deps, disk, log, tick: (ms: number) => (t += ms) }
}

describe('order PDF loader', () => {
  test('first open downloads and stores; the second never touches the network', async () => {
    const h = harness()
    const load = createOrderPdfLoader(h.deps)
    const a = await load('a')
    expect(a.cached).toBe(false)
    expect(a.filename).toBe('qaror.pdf')
    expect(Buffer.from(a.bytes).toString()).toBe('%PDF-1.4 hello')
    const b = await load('a')
    expect(b.cached).toBe(true)
    expect(h.log.fetches).toEqual(['a'])
  })
  test('a download that never answers is given up on after the deadline, and the next order goes on', async () => {
    const h = harness()
    const hang = new Promise<Uint8Array>(() => {}) // a step that never answers
    h.deps.fetch = async (id: string) => (id === 'stuck' ? hang : new TextEncoder().encode('%PDF-1.4 hello'))
    const load = createOrderPdfLoader(h.deps, 0, 30 * 60_000, 40)
    await expect(load('stuck')).rejects.toThrow(/daqiqada tugamadi/)
    expect((await load('next')).saved).toBe(true) // the queue was not held by the stuck one
  })
  test('with several lanes downloads run at once, with one lane (the default) one at a time', async () => {
    const run = async (lanes: number | undefined): Promise<number> => {
      let now = 0
      let max = 0
      const h = harness(async () => {
        now++
        max = Math.max(max, now)
        await new Promise((r) => setTimeout(r, 15))
        now--
        return wrap(PDF)
      })
      if (lanes !== undefined) h.deps.lanes = () => lanes
      const load = createOrderPdfLoader(h.deps, 0)
      await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => load(id)))
      return max
    }
    expect(await run(undefined)).toBe(1)
    expect(await run(1)).toBe(1)
    expect(await run(3)).toBe(3)
  })
  test('lanes never start two downloads at the same moment: the start slots are reserved', async () => {
    const h = harness()
    h.deps.lanes = () => 4
    const load = createOrderPdfLoader(h.deps, 2000)
    await Promise.all(['a', 'b', 'c', 'd'].map((id) => load(id)))
    // the first starts at once; each other one is placed one gap after the one before it (a shared fake clock moves on as each waits: three waits of one gap, never two at the same moment)
    expect(h.log.sleeps).toEqual([2000, 2000, 2000])
  })
  test('two requests for the same order at once spend ONE captcha', async () => {
    const h = harness()
    const load = createOrderPdfLoader(h.deps)
    await Promise.all([load('a'), load('a'), load('a')])
    expect(h.log.fetches).toEqual(['a'])
  })
  test('different orders go one at a time with a gap between them', async () => {
    let running = 0
    let max = 0
    const h = harness(async () => {
      running++
      max = Math.max(max, running)
      await Promise.resolve()
      running--
      return wrap(PDF)
    })
    const load = createOrderPdfLoader(h.deps, 2000)
    await Promise.all([load('a'), load('b'), load('c')])
    expect(max).toBe(1)
    expect(h.log.fetches).toEqual(['a', 'b', 'c'])
    expect(h.log.sleeps).toEqual([2000, 2000]) // first starts at once; the next two wait the gap
  })
  test('no wait when the last download was long ago', async () => {
    const h = harness()
    const load = createOrderPdfLoader(h.deps, 2000)
    await load('a')
    h.tick(10_000)
    await load('b')
    expect(h.log.sleeps).toEqual([])
  })
  test('a failure does not block the queue and is not stored', async () => {
    let n = 0
    const h = harness(async () => {
      if (n++ === 0) throw new Error('boom')
      return wrap(PDF)
    })
    const load = createOrderPdfLoader(h.deps, 0)
    const [a, b] = await Promise.allSettled([load('a'), load('b')])
    expect(a.status).toBe('rejected')
    expect(b.status).toBe('fulfilled')
    expect(h.disk.has('a')).toBe(false)
    expect(h.disk.has('b')).toBe(true)
    await expect(load('a')).resolves.toBeTruthy() // and the failed one can be tried again
  })
  test('an error page is never stored', async () => {
    const h = harness(async () => enc('<html>nope</html>'))
    const load = createOrderPdfLoader(h.deps, 0)
    await expect(load('a')).rejects.toBeInstanceOf(NotPdfError)
    expect(h.disk.size).toBe(0)
  })
  test('a plain (unwrapped) PDF works too', async () => {
    const h = harness(async () => PDF)
    const r = await createOrderPdfLoader(h.deps, 0)('a')
    expect(r.filename).toBeNull()
    expect(h.disk.has('a')).toBe(true)
  })
  test('a failing disk write still returns the file', async () => {
    const h = harness()
    h.deps.write = async () => {
      throw new Error('ENOSPC')
    }
    const r = await createOrderPdfLoader(h.deps, 0)('a')
    expect(Buffer.from(r.bytes).subarray(0, 5).toString()).toBe('%PDF-')
  })
})

describe('pdf-store (real disk)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sud-pdf-'))
  process.env.PUBLIC_ORDERS_DIR = dir
  mock.module('server-only', () => ({}))
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
  const ID = '32dea92e-cab2-4b4f-a6b3-0f4366ac2caa'

  test('write → read round trip, private file, nothing left over', async () => {
    const { readPdf, writePdf } = await import('../pdf-store')
    expect(await readPdf(ID)).toBeNull()
    await writePdf(ID, PDF)
    expect(Buffer.from((await readPdf(ID))!).toString()).toBe('%PDF-1.4 hello')
    expect(fs.readdirSync(path.join(dir, 'files'))).toEqual([`${ID}.pdf`])
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'files', `${ID}.pdf`)).mode & 0o777).toBe(0o600)
  })
  test('only a uuid becomes a file name', async () => {
    const { readPdf, writePdf } = await import('../pdf-store')
    await expect(writePdf('../../etc/passwd', PDF)).rejects.toThrow()
    expect(await readPdf('../../etc/passwd')).toBeNull()
  })
  test('a damaged file reads as «not stored»', async () => {
    const { readPdf } = await import('../pdf-store')
    const bad = '11111111-1111-1111-1111-111111111111'
    fs.writeFileSync(path.join(dir, 'files', `${bad}.pdf`), 'garbage')
    expect(await readPdf(bad)).toBeNull()
  })
})

describe('captcha refusal → manual download', () => {
  const refuse = async () => {
    throw new CaptchaRefusedError('public.sud.uz file: captcha oʻtmadi · bu kompyuter: token qabul qilinmadi')
  }

  test('a refusal becomes «manual download required» and the automatic route rests, no more captchas spent', async () => {
    const h = harness(refuse)
    const load = createOrderPdfLoader(h.deps)
    await expect(load('a')).rejects.toBeInstanceOf(ManualDownloadRequired)
    await expect(load('b')).rejects.toBeInstanceOf(ManualDownloadRequired)
    expect(h.log.fetches).toEqual(['a']) // «b» never reached the site
  })
  test('a request queued behind the refused one is also stopped (it must not spend three more captchas)', async () => {
    const h = harness(refuse)
    const load = createOrderPdfLoader(h.deps)
    const results = await Promise.allSettled([load('a'), load('b'), load('c')])
    expect(results.every((r) => r.status === 'rejected' && r.reason instanceof ManualDownloadRequired)).toBe(true)
    expect(h.log.fetches).toEqual(['a'])
  })
  test('the pause ends after 30 min; «qayta urinish» reopens it at once', async () => {
    let refusing = true
    const h = harness(async () => {
      if (refusing) throw new CaptchaRefusedError('public.sud.uz file: captcha oʻtmadi')
      return wrap(PDF)
    })
    const load = createOrderPdfLoader(h.deps)
    await expect(load('a')).rejects.toBeInstanceOf(ManualDownloadRequired)
    refusing = false
    await expect(load('a')).rejects.toBeInstanceOf(ManualDownloadRequired) // still resting
    expect((await load('a', { retryAuto: true })).cached).toBe(false) // the person asked
    const h2 = harness(async () => wrap(PDF))
    const load2 = createOrderPdfLoader(h2.deps)
    refusing = true
    h2.deps.fetch = async () => { throw new CaptchaRefusedError('x') }
    await expect(load2('z')).rejects.toBeInstanceOf(ManualDownloadRequired)
    h2.tick(31 * 60_000)
    h2.deps.fetch = async () => wrap(PDF)
    expect((await load2('z')).cached).toBe(false)
  })
  test('other failures are NOT turned into a manual request (a timeout is just a timeout)', async () => {
    const h = harness(async () => { throw new Error('public.sud.uz file: HTTP 500') })
    const load = createOrderPdfLoader(h.deps)
    await expect(load('a')).rejects.toThrow('HTTP 500')
    await expect(load('a')).rejects.toThrow('HTTP 500') // tried again, not rested
    expect(h.log.fetches.length).toBe(2)
  })
  test('a file that is already on disk is served even while the automatic route rests', async () => {
    const h = harness(refuse)
    const load = createOrderPdfLoader(h.deps)
    await expect(load('a')).rejects.toBeInstanceOf(ManualDownloadRequired)
    h.disk.set('b', PDF)
    expect((await load('b')).cached).toBe(true)
  })
})

describe('pdfFromUpload (a file the person saved from public.sud.uz)', () => {
  test('plain PDF and multipart envelope are both accepted', () => {
    expect(Buffer.from(pdfFromUpload(PDF).bytes).toString()).toBe('%PDF-1.4 hello')
    const w = pdfFromUpload(new Uint8Array(wrap(PDF, 'a.pdf')))
    expect(Buffer.from(w.bytes).toString()).toBe('%PDF-1.4 hello')
    expect(w.filename).toBe('a.pdf')
  })
  test('anything else is refused (an HTML error page, a wrong file, an empty body)', () => {
    expect(() => pdfFromUpload(enc('<html>403</html>'))).toThrow(NotPdfError)
    expect(() => pdfFromUpload(new Uint8Array())).toThrow(NotPdfError)
  })
  test('a large file passes unchanged (no size logic in the unwrap)', () => {
    const big = new Uint8Array(20 * 1024 * 1024)
    big.set(enc('%PDF-1.7'))
    expect(pdfFromUpload(big).bytes.length).toBe(big.length)
  })
})

describe('an envelope inside an envelope (some published files are the multipart dump itself)', () => {
  test('is unwrapped layer by layer, and the file name is the innermost one', () => {
    const inner = Buffer.concat([
      Buffer.from('--5bus5qPnXQ7i3R\r\nContent-Disposition: form-data; name="file"; filename="Ижро варақаси 734.pdf"\r\nContent-Type: application/pdf\r\n\r\n'),
      Buffer.from(PDF),
      Buffer.from('\r\n--5bus5qPnXQ7i3R--\r\n'),
    ])
    const r = pdfFromUpload(wrap(inner, 'outer.bin'))
    expect(Buffer.from(r.bytes).toString()).toBe('%PDF-1.4 hello')
    expect(r.filename).toBe('Ижро варақаси 734.pdf')
    // three layers is the limit; a plain PDF and a single envelope behave as before
    expect(pdfFromUpload(wrap(wrap(wrap(PDF)))).bytes).toEqual(new Uint8Array(PDF))
    expect(() => pdfFromUpload(wrap(wrap(wrap(wrap(PDF)))))).toThrow(NotPdfError)
    expect(Buffer.from(pdfFromUpload(PDF).bytes).toString()).toBe('%PDF-1.4 hello')
  })
})

describe('an answer that could not be opened is kept, and opened later without a new download', () => {
  const U = '11111111-2222-3333-4444-555555555555'
  const unreadable = Buffer.from('--B\r\nContent-Disposition: form-data; name="file"; filename="Ижро.pdf"\r\n\r\nGARBAGE, not a pdf at all', 'utf8')
  function rig() {
    const disk = new Map<string, Uint8Array>()
    const raws = new Map<string, Uint8Array>()
    const fetched: string[] = []
    const deps: OrderPdfDeps = {
      read: async (id) => disk.get(id) ?? null,
      write: async (id, b) => void disk.set(id, b),
      fetch: async (id) => (fetched.push(id), unreadable),
      readRaw: async (id) => raws.get(id) ?? null,
      keepRaw: async (id, r) => void raws.set(id, r),
      dropRaw: async (id) => void raws.delete(id),
      sleep: async () => {},
      now: () => 1,
    }
    return { load: createOrderPdfLoader(deps, 0), disk, raws, fetched }
  }
  test('the unreadable envelope is kept; the next try uses the kept copy when it opens now, and the copy is dropped', async () => {
    const r = rig()
    await expect(r.load(U)).rejects.toBeInstanceOf(NotPdfError)
    expect(r.raws.has(U)).toBe(true)
    expect(r.fetched).toEqual([U])
    // «the parser learned the shape»: the kept answer is now one that opens
    r.raws.set(U, wrap(PDF))
    const ok = await r.load(U)
    expect(ok.saved).toBe(true)
    expect(Buffer.from(r.disk.get(U)!).toString()).toBe('%PDF-1.4 hello')
    expect(r.fetched).toEqual([U]) // no second download
    expect(r.raws.has(U)).toBe(false)
  })
  test('a kept copy that still does not open goes back to the site', async () => {
    const r = rig()
    await expect(r.load(U)).rejects.toBeInstanceOf(NotPdfError)
    await expect(r.load(U)).rejects.toBeInstanceOf(NotPdfError)
    expect(r.fetched).toEqual([U, U])
  })
})
