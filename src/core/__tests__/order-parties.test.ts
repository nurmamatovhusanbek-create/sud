import { describe, expect, test } from 'bun:test'
import { brandTerm, classifyParty, dropDescriptor, legalFormOf, matchHead, clampLanes, estimateSeconds, matchBrand, coreName, matchOrginfo, partiesOfDetail, partyLine, planOf, searchTerms, SECONDS_PER_CASE_PAGE, SECONDS_PER_ORGINFO_NAME, splitParties, summarizeWhy, whyUnconfirmed, type PartyGroup, type PartyInput } from '../order-parties'
import type { FullCaseData } from '@/lib/court-case-types'

const detail = (g: Record<string, string>): FullCaseData => ({ general: { plaintiff: '', plaintiffTin: '', defendant: '', defendantTin: '', thirdParty: '', ...g } as never, firstInstance: null, appellate: null, cassation: null, inspection: null })

describe('what kind of party a name is', () => {
  test('a legal form or quotes: a company, in either script', () => {
    expect(classifyParty('«ПРОКАБ» МЧЖ')).toBe('company')
    expect(classifyParty('ULTRA MAX MCHJ')).toBe('company')
    expect(classifyParty('"Anor" aksiyadorlik jamiyati')).toBe('company')
    expect(classifyParty('Ипотека банк АЖ')).toBe('company')
  })
  test('a state body or a branch: other (looked up, but strictly)', () => {
    expect(classifyParty('Toshkent shahar Soliq boshqarmasi')).toBe('other')
    expect(classifyParty('Davlat soliq inspeksiyasi')).toBe('other')
  })
  test('a personal name: a person (never sent to orginfo)', () => {
    expect(classifyParty('KARIMOV A.')).toBe('person')
    expect(classifyParty('Каримов Азиз Рустамович')).toBe('person')
  })
})

describe('the parties of a case page', () => {
  test('a field may list several parties; «-» and empty are none; the STIR attaches only to a single party', () => {
    expect(splitParties('A MCHJ; B MCHJ\nC AJ')).toEqual(['A MCHJ', 'B MCHJ', 'C AJ'])
    expect(splitParties('-')).toEqual([])
    expect(splitParties(undefined)).toEqual([])
    const p = partiesOfDetail(detail({ plaintiff: 'ANOR BANK AJ', plaintiffTin: '207275139', defendant: 'A MCHJ; B MCHJ', defendantTin: '111111111' }))
    expect(p).toEqual([
      { role: 'plaintiff', name: 'ANOR BANK AJ', tin: '207275139' },
      { role: 'defendant', name: 'A MCHJ', tin: '' },
      { role: 'defendant', name: 'B MCHJ', tin: '' },
    ])
  })
  test('no page, no parties', () => {
    expect(partiesOfDetail(null)).toEqual([])
    expect(partiesOfDetail({ general: null, firstInstance: null, appellate: null, cassation: null, inspection: null })).toEqual([])
  })
})

describe('what is typed into orginfo', () => {
  test('the name without quotes and legal-form words, in the court\'s own spelling first, then the Latin skeleton', () => {
    const t = searchTerms('«ПРОКАБ» МЧЖ')
    expect(t[0]).toBe('ПРОКАБ')
    expect(t.length).toBeGreaterThanOrEqual(1)
    expect(searchTerms('ULTRA MAX MCHJ')[0]).toBe('ULTRA MAX')
  })
  test('a Latin name is searched once (its skeleton is the same words), a Cyrillic one twice (its Latin spelling may differ from the register\'s)', () => {
    expect(searchTerms('ASKA-TRUST')).toEqual(['ASKA-TRUST'])
    expect(searchTerms('ALIBAZAR GLOBAL MCHJ')).toEqual(['ALIBAZAR GLOBAL'])
    expect(searchTerms('«ПРОКАБ» МЧЖ')).toHaveLength(2)
  })
  test('a name too short to search is not searched', () => {
    expect(searchTerms('«А» МЧЖ')).toEqual([])
  })
})

describe('choosing the company in orginfo\'s answer', () => {
  const hits = [
    { name: 'PROKAB MCHJ', tin: '300000001' },
    { name: 'PROKAB TRADE MCHJ', tin: '300000002' },
    { name: 'ANOR BANK AJ', tin: '207275139' },
  ]
  test('the same name wins, even in another script and spelling', () => {
    expect(matchOrginfo('«ПРОКАБ» МЧЖ', hits)).toMatchObject({ kind: 'found', tin: '300000001', conf: 'exact' })
    expect(matchOrginfo('ANOR BANK AKSIYADORLIK JAMIYATI', hits)).toMatchObject({ kind: 'found', tin: '207275139', conf: 'exact' })
  })
  test('only a part of the name in common but one company: accepted as partial; a different company: none', () => {
    expect(matchOrginfo('PROKAB TRADE', [{ name: 'PROKAB TRADE GROUP MCHJ', tin: '300000009' }])).toMatchObject({ kind: 'found', tin: '300000009', conf: 'partial' })
    expect(matchOrginfo('ORIENT TRADE MCHJ', hits)).toEqual({ kind: 'none' })
  })
  test('two companies with the same name: none is chosen, both are named', () => {
    const r = matchOrginfo('ALFA MCHJ', [{ name: 'ALFA MCHJ', tin: '300000011' }, { name: 'ALFA MCHJ', tin: '300000012' }])
    expect(r.kind).toBe('ambiguous')
    if (r.kind === 'ambiguous') expect(r.candidates).toHaveLength(2)
  })
  test('a result without a real STIR is never chosen; the first result is NOT taken just because it is first', () => {
    expect(matchOrginfo('ALFA MCHJ', [{ name: 'ALFA MCHJ', tin: '—' }])).toEqual({ kind: 'none' })
    expect(matchOrginfo('ZETA MCHJ', hits)).toEqual({ kind: 'none' })
  })
})

describe('a name with several registrations: the active company first', () => {
  const live = { name: '"ANOR BANK" aksiyadorlik jamiyati', tin: '207324986', active: true }
  const old = { name: 'Anor bank', tin: '200482020', active: false }
  test('one active company has the name, a liquidated namesake does not make it ambiguous', () => {
    expect(matchOrginfo('ANOR BANK AJ', [old, live])).toMatchObject({ kind: 'found', tin: '207324986', conf: 'exact' })
  })
  test('only a liquidated registration has the name: its STIR is kept, marked «liquidated»; several liquidated ones stay ambiguous', () => {
    expect(matchOrginfo('ANOR BANK AJ', [old])).toMatchObject({ kind: 'found', tin: '200482020', conf: 'liquidated' })
    const r = matchOrginfo('ANOR BANK AJ', [old, { ...old, tin: '200482021' }])
    expect(r.kind).toBe('ambiguous')
  })
  test('two ACTIVE companies with the same name are still ambiguous, and the candidates say which are liquidated', () => {
    const r = matchOrginfo('ANOR BANK AJ', [live, { ...live, tin: '300000001' }, old])
    expect(r.kind).toBe('ambiguous')
    if (r.kind === 'ambiguous') expect(r.candidates.join(' ')).not.toContain('tugatilgan')
    const all = matchOrginfo('ANOR BANK AJ', [{ ...old, tin: '200000001' }, { ...old, tin: '200000002' }])
    if (all.kind === 'ambiguous') expect(all.candidates.join(' ')).toContain('tugatilgan')
  })
})

describe('the brand word, when the full name finds nothing on orginfo', () => {
  // what orginfo answered for «КАПИТАЛБАНК» (read live, Dec 2026): the bank itself and two liquidated branches
  const live = [
    { name: '"KAPITALBANK" aksiyadorlik tijorat banki', tin: '207127843', active: true },
    { name: 'KAPITALBANK KAPITAL 24 CHAKANA BIZNES FILIALI', tin: '207275139', active: false },
    { name: 'ТОШКЕНТ Ш., "КАПИТАЛБАНК" АТ БАНКИНИНГ МИРЗО УЛУГБЕК ФИЛИАЛИ', tin: '205549984', active: false },
  ]
  test('the brand of a name is its first real word, and only a name with more words has one', () => {
    expect(brandTerm('КАПИТАЛБАНК АТ БАНКИНИНГ СИРГАЛИ ФИЛИАЛИ')).toBe('КАПИТАЛБАНК')
    expect(brandTerm('«КАПИТАЛБАНК» АТ БАНКИ')).toBe('КАПИТАЛБАНК')
    expect(brandTerm('ASKA-TRUST')).toBeNull() // one word: nothing shorter to try
    expect(brandTerm('«ОМАД» МЧЖ')).toBeNull()
    expect(brandTerm('ТОШ ШАХАР ҚУРИЛИШ')).not.toBe('ТОШ') // too short to be a brand
  })
  test('a branch of the bank gets the working bank\'s STIR as «brand»; the liquidated branches are not candidates', () => {
    expect(matchBrand('КАПИТАЛБАНК АТ БАНКИНИНГ СИРГАЛИ ФИЛИАЛИ', live)).toMatchObject({ kind: 'found', tin: '207127843', conf: 'brand' })
  })
  test('a common word is never a brand: a page of ten is cut off, so nothing is decided', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ name: `TOSHKENT STROY ${i} MCHJ`, tin: `30000000${i}`, active: true }))
    expect(matchBrand('TOSHKENT STROY QURILISH', many)).toEqual({ kind: 'none' })
  })
  test('two working companies with the same brand word: ambiguous; a different brand: none', () => {
    const two = [{ name: 'KAPITALBANK ATB', tin: '300000001', active: true }, { name: 'KAPITALBANK AJ', tin: '300000002', active: true }]
    expect(matchBrand('КАПИТАЛБАНК АТ БАНКИ', two).kind).toBe('ambiguous')
    // another company that merely STARTS with the same word is not «the brand's company» at all
    expect(matchBrand('КАПИТАЛБАНК АТ БАНКИ', [{ name: 'KAPITALBANK ALFA MCHJ', tin: '300000001', active: true }, { name: 'KAPITALBANK BETA MCHJ', tin: '300000002', active: true }]).kind).toBe('none')
    expect(matchBrand('ЗАРБДОР ТРЕЙД', live)).toEqual({ kind: 'none' })
  })
})

describe('the plan: what a run costs, and which cases go first', () => {
  const P = (name: string, tin = ''): PartyInput => ({ role: 'defendant', name, tin })
  const free = (p: PartyInput) => !!p.tin || p.name === 'Karimov A.B.'
  test('sorts free cases first, then those that only need orginfo, then those whose page must be fetched; keeps the given order inside a group', () => {
    const cases = [
      { caseNumber: 'fetch-1', parties: null },
      { caseNumber: 'orginfo-1', parties: [P('ALFA MCHJ')] },
      { caseNumber: 'free-1', parties: [P('BETA MCHJ', '111111111'), P('Karimov A.B.')] },
      { caseNumber: 'fetch-2', parties: null },
      { caseNumber: 'free-2', parties: [P('Karimov A.B.')] },
      { caseNumber: 'orginfo-2', parties: [P('ALFA MCHJ'), P('GAMMA MCHJ')] },
    ]
    const { order, plan } = planOf(cases, free)
    expect(order.map((i) => cases[i]!.caseNumber)).toEqual(['free-1', 'free-2', 'orginfo-1', 'orginfo-2', 'fetch-1', 'fetch-2'])
    expect(plan).toMatchObject({ cases: 6, free: 2, stored: 2, fetch: 2 })
  })
  test('a name is counted once however many cases it is in', () => {
    const cases = [1, 2, 3, 4].map((i) => ({ caseNumber: `c${i}`, parties: [P('ALFA MCHJ')] }))
    expect(planOf(cases, free).plan.names).toBe(1)
  })
  test('the names a fetched case will bring are guessed from the stored ones; the time follows the job pace', () => {
    const stored = [1, 2].map((i) => ({ caseNumber: `s${i}`, parties: [P(`NOM${i} MCHJ`)] })) // 2 stored cases, 2 names: 1 per case
    const fetch = [1, 2, 3, 4].map((i) => ({ caseNumber: `f${i}`, parties: null }))
    const { plan } = planOf([...stored, ...fetch], free)
    expect(plan).toMatchObject({ names: 2, fetch: 4, fetchNames: 4 })
    expect(plan.seconds).toBe(estimateSeconds({ fetch: 4, names: 2, fetchNames: 4 }))
    expect(plan.secondsMin).toBe(estimateSeconds({ fetch: 4, names: 2, fetchNames: 0 })) // the lower bound: the pages and the names already known, none of the guessed ones
    expect(plan.secondsMin).toBeLessThan(plan.seconds)
    // the court lane and the orginfo lane work at the same time: the slower one sets the time (one lane: 6 names, 4 pages)
    expect(plan.seconds).toBe(Math.round(Math.max(4 * SECONDS_PER_CASE_PAGE, 6 * SECONDS_PER_ORGINFO_NAME)))
  })
  test('more orginfo lanes cut the name time, never the court time', () => {
    const p = { fetch: 100, names: 300, fetchNames: 0 }
    expect(estimateSeconds(p, 1)).toBe(Math.round(300 * SECONDS_PER_ORGINFO_NAME))
    expect(estimateSeconds(p, 3)).toBe(Math.round((300 * SECONDS_PER_ORGINFO_NAME) / 3))
    expect(estimateSeconds(p, 6)).toBe(Math.round(Math.max(100 * SECONDS_PER_CASE_PAGE, (300 * SECONDS_PER_ORGINFO_NAME) / 6))) // the pages are now the slower side
    expect(estimateSeconds(p, 99)).toBe(estimateSeconds(p, 6)) // the lanes are clamped to the limit
    expect(clampLanes(0)).toBe(1)
    expect(clampLanes('x')).toBe(3)
    expect(clampLanes(4.4)).toBe(4)
  })
  test('with nothing stored to learn from, 0.6 names per fetched case; no cases, no time', () => {
    expect(planOf([{ caseNumber: 'f', parties: null }, { caseNumber: 'g', parties: null }], free).plan.fetchNames).toBe(1)
    expect(planOf([], free).plan).toMatchObject({ cases: 0, seconds: 0 })
  })
})

describe('a wrong firm is never taken as the right one', () => {
  const STATE = 'O‘ZBEKISTON RESPUBLIKASI DAVLAT AKTIVLARINI BOSHQARISH AGENTLIGI HUZURIDAGI DAVLAT MULKI OBYEKTLARIDAN SAMARALI FOYDALANISH MARKAZINING TOSHKENT VILOYATI HUDUDIY BOSHQARMASI DAVLAT MUASSASASI'
  test('a state body\'s name has no brand: its first word is the country, and a search for it lists a thousand unrelated bodies', () => {
    expect(brandTerm(STATE)).toBeNull()
    expect(brandTerm('O‘ZBEKISTON POCHTASI AJ')).toBeNull() // the first word is generic even for a real company
    expect(brandTerm('TOSHKENT SHAHAR HOKIMLIGI')).toBeNull()
    expect(brandTerm('ЎЗБЕКИСТОН РЕСПУБЛИКАСИ ДАВЛАТ СОЛИҚ ҚЎМИТАСИ')).toBeNull()
  })
  test('a brand word followed by anything but legal / bank words is not a brand', () => {
    expect(brandTerm('КАПИТАЛБАНК ТОШКЕНТ ВИЛОЯТИ БОШҚАРМАСИ')).toBeNull() // a regional body of something else
    expect(brandTerm('КАПИТАЛБАНК АТ БАНКИНИНГ СИРГАЛИ ФИЛИАЛИ')).toBe('КАПИТАЛБАНК') // the intended case still works
  })
  test('a company that only STARTS with the brand word is not the brand\'s company', () => {
    const hits = [{ name: 'O‘ZBEKISTON POCHTASI', tin: '300000010', active: true }, { name: 'KAPITALBANK ATB', tin: '207127843', active: true }]
    expect(matchBrand('KAPITALBANK AT BANKINING FILIALI', hits)).toMatchObject({ kind: 'found', tin: '207127843', conf: 'brand' })
    expect(matchBrand('OZBEKISTON AT BANKINING FILIALI', [{ name: 'O‘ZBEKISTON POCHTASI', tin: '300000010', active: true }])).toEqual({ kind: 'none' })
  })
  test('PARTIAL goes one way: the court\'s name INSIDE the registered one is accepted; a registered name inside a longer court name (its parent) is not', () => {
    // the court wrote the regional body; orginfo has only the CENTRE (its parent): that is another company
    const centre = { name: 'DAVLAT MULKI OBYEKTLARIDAN SAMARALI FOYDALANISH MARKAZI', tin: '300000020', active: true }
    expect(matchOrginfo('DAVLAT MULKI OBYEKTLARIDAN SAMARALI FOYDALANISH MARKAZI TOSHKENT VILOYATI HUDUDIY BOSHQARMASI', [centre]).kind).toBe('none')
    // the court's short name inside the longer registered one still works
    expect(matchOrginfo('PROKAB TRADE', [{ name: 'PROKAB TRADE GROUP MCHJ', tin: '300000009' }])).toMatchObject({ kind: 'found', conf: 'partial' })
  })
  test('a weak STIR is shown with «≈» in the list line, an exact one is not', () => {
    const weak = { role: 'defendant' as const, name: 'PROKAB TRADE', kind: 'company' as const, tin: '300000009', conf: 'partial' as const }
    expect(partyLine([weak])).toBe('Javobgar: PROKAB TRADE (STIR 300000009 ≈)')
    expect(partyLine([{ ...weak, conf: 'exact' as const }])).toBe('Javobgar: PROKAB TRADE (STIR 300000009)')
  })
})

describe('the names first: the commonest name unlocks the most cases', () => {
  const P = (name: string): PartyInput => ({ role: 'defendant', name, tin: '' })
  const none = () => false // every company is still to be searched
  test('cases that need ONE name go before those that need two; the commonest name first', () => {
    const cases = [
      { caseNumber: 'two', parties: [P('RARE ONE MCHJ'), P('RARE TWO MCHJ')] },
      { caseNumber: 'rare', parties: [P('RARE ONE MCHJ')] },
      { caseNumber: 'hot-1', parties: [P('HOT BANK AJ')] },
      { caseNumber: 'hot-2', parties: [P('HOT BANK AJ')] },
      { caseNumber: 'hot-3', parties: [P('HOT BANK AJ')] },
    ]
    const { order, plan } = planOf(cases, none)
    expect(order.map((i) => cases[i]!.caseNumber)).toEqual(['hot-1', 'hot-2', 'hot-3', 'rare', 'two'])
    expect(plan.names).toBe(3) // HOT BANK, RARE ONE, RARE TWO: each searched once however many cases need it
  })
  test('the coverage curve says how many cases are finished after the K commonest names, and what that costs', () => {
    const hot = Array.from({ length: 6 }, (_, i) => ({ caseNumber: `h${i}`, parties: [P('HOT BANK AJ')] }))
    const rare = Array.from({ length: 20 }, (_, i) => ({ caseNumber: `r${i}`, parties: [P(`RARE ${String.fromCharCode(65 + i)}${String.fromCharCode(97 + i)}X MCHJ`)] })) // 20 names, one case each
    const { plan } = planOf([...hot, ...rare], none)
    expect(plan.names).toBe(21)
    expect(plan.coverage[0]).toMatchObject({ names: 10, cases: 6 + 9 }) // HOT BANK (6 cases) and nine rare ones
    const last = plan.coverage[plan.coverage.length - 1]!
    expect(last).toMatchObject({ names: 21, cases: 26 }) // every name: every stored case
    expect(last.seconds).toBe(Math.round(21 * SECONDS_PER_ORGINFO_NAME))
    expect(plan.coverage.map((c) => c.names)).toEqual([10, 21]) // 100 and 1000 are beyond the list: no point for them
  })
  test('no open names, no curve', () => {
    expect(planOf([{ caseNumber: 'x', parties: [P('X MCHJ')] }], () => true).plan.coverage).toEqual([])
  })
})


describe('why a company has no confirmed STIR', () => {
  const G = (o: Partial<PartyGroup>): PartyGroup => ({ fold: 'x', name: 'ORION TRADE MCHJ', kind: 'company', conf: 'none', parties: 1, cases: 1, candidates: '', askedAt: 0, elsewhere: 0, ...o })
  test('the first reason that fits: the same name settled elsewhere, several candidates, an unknown name, a short or generic one, a state body', () => {
    expect(whyUnconfirmed(G({ elsewhere: 1, conf: 'ambiguous' }))).toBe('elsewhere')
    expect(whyUnconfirmed(G({ elsewhere: 2, conf: 'none' }))).toBe('noMatch') // two different STIRs for one name settle nothing
    expect(whyUnconfirmed(G({ conf: 'ambiguous', candidates: '1 A\n2 B' }))).toBe('ambiguous2')
    expect(whyUnconfirmed(G({ conf: 'ambiguous', candidates: '1 A\n2 B\n3 C' }))).toBe('ambiguousMany')
    expect(whyUnconfirmed(G({}))).toBe('noMatch')
    expect(whyUnconfirmed(G({ name: 'ABC MCHJ' }))).toBe('short')
    expect(whyUnconfirmed(G({ kind: 'other', name: 'Soliq inspeksiyasi' }))).toBe('other')
    expect(whyUnconfirmed(G({ conf: '' }))).toBe('unknown')
  })
  test('the summary adds up, leaves out empty reasons, counts names the next run asks again, and lists the most frequent names first', () => {
    const now = 100 * 86_400_000
    const groups = [
      G({ fold: 'a', name: 'ALFA STROY MCHJ', parties: 40, cases: 30, askedAt: now - 15 * 86_400_000 }), // asked 15 days ago: asked again
      G({ fold: 'b', name: 'BETA GRUPP MCHJ', parties: 3, cases: 3, conf: 'ambiguous', candidates: '1 A\n2 B\n3 C\n4 D', askedAt: now - 86_400_000 }),
      G({ fold: 'c', name: 'GAMMA PLYUS MCHJ', parties: 7, cases: 5, elsewhere: 1, askedAt: now - 20 * 86_400_000 }),
    ]
    const s = summarizeWhy(groups, now, 2)
    expect(s.unconfirmed).toEqual({ parties: 50, names: 3 })
    expect(s.reasons).toEqual([
      { key: 'elsewhere', parties: 7, names: 1 },
      { key: 'ambiguousMany', parties: 3, names: 1 },
      { key: 'noMatch', parties: 40, names: 1 },
    ])
    expect(s.reasons.reduce((t, r) => t + r.parties, 0)).toBe(s.unconfirmed.parties)
    expect(s.reask).toEqual({ parties: 47, names: 2 })
    expect(s.top.map((t) => t.name)).toEqual(['ALFA STROY MCHJ', 'GAMMA PLYUS MCHJ'])
    expect(summarizeWhy(groups, now, 3).top[2]!.candidates).toEqual(['1 A', '2 B', '3 C'])
    expect(summarizeWhy([], now)).toEqual({ unconfirmed: { parties: 0, names: 0 }, reasons: [], reask: { parties: 0, names: 0 }, top: [] })
  })
})

describe('the names the owner tried by hand on orginfo (Dec 2026)', () => {
  const ASK = '"ASKLEPIY" MAS`ULIYATI CHEKLANGAN JAMIYAT XORIJIY KORXONA'
  const STATE = '"TOSHKENT SHAHAR SOLIQ BOSHQARMASI" DAVLAT MUASSASASI'
  const LONG = '"DAVLAT AKTIVLARINI BOSHQARISH AGENLIGI HUZURIDAGI DAVLAT MULKI OBYEKTLARIDAN SAMARALI FOYDALANISH MARKAZINING TOSHKENT SHAHAR HUDUDIY BOSHQARMASI" DAVLAT MUASSASASI'

  test('the search leaves out «XORIJIY KORXONA», «DAVLAT MUASSASASI» and «DM»; a name with a long legal form is asked WITH that form first (few companies), then without it', () => {
    // «all words» and the full court name found nothing; without the kind-of-body words, with the main legal form kept, orginfo answered (then the brand alone, for the case the form hides it)
    expect(searchTerms(ASK)).toEqual(['ASKLEPIY MAS\'ULIYATI CHEKLANGAN JAMIYAT', 'ASKLEPIY'])
    expect(searchTerms(STATE)).toEqual(['TOSHKENT SHAHAR SOLIQ BOSHQARMASI'])
    expect(searchTerms('"TOSHKENT SHAHAR SOLIQ BOSHQARMASI" DM')).toEqual(['TOSHKENT SHAHAR SOLIQ BOSHQARMASI'])
    expect(searchTerms('"MIROBOD TUMAN SOLIQ INSPEKSIYASI" ДМ')[0]).toBe('MIROBOD TUMAN SOLIQ INSPEKSIYASI')
    expect(searchTerms('УЧРЕЖДЕНИЕ "O`ZBEKISTON MILLIY GVARDIYASI QO`RIQLASH BOSH BOSHQARMASI"')[0]).toBe("O'ZBEKISTON MILLIY GVARDIYASI QO'RIQLASH BOSH BOSHQARMASI")
    // a plain MChJ is searched as before
    expect(searchTerms('ALIBAZAR GLOBAL MCHJ')).toEqual(['ALIBAZAR GLOBAL'])
  })

  test('the court\'s «ASKLEPIY … XORIJIY KORXONA» is the one registered «ASKLEPIY», not its namesakes', () => {
    const hits = [
      { name: '"ASKLEPIY" mas`uliyati cheklangan jamiyati', tin: '200712872' },
      { name: '"ASKLEPIY-PHARM" mas‘uliyati cheklangan jamiyati', tin: '307601006', active: false },
      { name: '"ASKLEPIY-SVIFT" mas‘uliyati cheklangan jamiyati', tin: '202717334' },
    ]
    expect(matchOrginfo(ASK, hits)).toEqual({ kind: 'found', tin: '200712872', conf: 'exact', orgName: '"ASKLEPIY" mas`uliyati cheklangan jamiyati' })
  })

  test('«… SOLIQ BOSHQARMASI» DAVLAT MUASSASASI is the register\'s «Toshkent shahar DAVLAT soliq boshqarmasi» (the word in another place), and no other body', () => {
    const hits = [
      { name: 'Toshkent shahar Davlat soliq boshqarmasi', tin: '201249885' },
      { name: 'Toshkent viloyati Davlat soliq boshqarmasi', tin: '300000011' },
      { name: 'Yunusobod tumani Davlat soliq inspeksiyasi', tin: '300000010' },
    ]
    for (const name of [STATE, '"TOSHKENT SHAHAR SOLIQ BOSHQARMASI" DM', 'TOSHKENT SHAHAR SOLIQ BOSHQARMASI']) {
      expect(matchOrginfo(name, hits)).toMatchObject({ kind: 'found', tin: '201249885', conf: 'exact' })
    }
    // the same words but a MORE specific court body is not the parent: the court's extra words are not inside the registered name
    expect(matchOrginfo('"TOSHKENT SHAHAR SOLIQ BOSHQARMASI MIROBOD BOLIMI" DM', hits)).toEqual({ kind: 'none' })
  })

  test('a very long state body written out in full matches its own registration', () => {
    const reg = 'DAVLAT AKTIVLARINI BOSHQARISH AGENLIGI HUZURIDAGI DAVLAT MULKI OBYEKTLARIDAN SAMARALI FOYDALANISH MARKAZINING TOSHKENT SHAHAR HUDUDIY BOSHQARMASI'
    expect(searchTerms(LONG)[0]).toBe(reg) // the name as the owner searched it by hand (its own «DAVLAT» words stay in this first search)
    expect(matchOrginfo(LONG, [{ name: reg, tin: '201502223' }])).toMatchObject({ kind: 'found', tin: '201502223', conf: 'exact' })
  })

  test('kind-of-body words never make two different companies the same, and a name left with almost nothing keeps its words', () => {
    expect(coreName(ASK)).toBe('asklepiy')
    expect(coreName('DAVLAT BANK')).toBe('davlat bank') // «bank» alone (4 letters) would match every bank
    expect(matchOrginfo('"BETA GRUPP" XORIJIY KORXONA', [{ name: '"BETA SERVIS" MCHJ', tin: '300000001' }])).toEqual({ kind: 'none' })
  })
})

describe('the apostrophe is part of the word (Dec 2026)', () => {
  test('«O‘zbekiston» is searched with its apostrophe, never as «ozbekiston», whichever apostrophe or alphabet the court used', () => {
    for (const apos of ['‘', 'ʻ', '’', '`', "'", '´']) {
      const terms = searchTerms(`«O${apos}ZBEKISTON TEMIR YO${apos}LLARI» AJ`)
      expect(terms, apos).toEqual(["O'ZBEKISTON TEMIR YO'LLARI"]) // the Latin skeleton is the same words: no second search
    }
    expect(searchTerms('"ÖZBEKISTON" MCHJ')).toEqual(["O'ZBEKISTON"]) // the 2026 alphabet is read in the old one
    expect(searchTerms('«ЎЗБЕКИСТОН ТЕМИР ЙЎЛЛАРИ» АЖ')[1]).toBe("o'zbekiston temir yo'llari") // a Cyrillic name: its Latin spelling keeps the apostrophes
    expect(searchTerms('"O‘ZBEKISTON RESPUBLIKASI MILLIY GVARDIYASI" DAVLAT MUASSASASI')).toEqual(["O'ZBEKISTON RESPUBLIKASI MILLIY GVARDIYASI"])
    // never the apostrophe-less word
    for (const name of ['O‘ZBEKISTON TEMIR YO‘LLARI AJ', 'ЎЗБЕКИСТОН ПОЧТАСИ АЖ', '"ÖZBEKISTON" MCHJ']) {
      for (const t of searchTerms(name)) expect(t.toLowerCase(), t).not.toMatch(/(^|\s)ozbekiston(\s|$)/)
    }
  })
  test('a name in the 2026 alphabet is compared with the register\'s old-alphabet name', () => {
    const hits = [{ name: '"O\'ZBEKISTON" mas\'uliyati cheklangan jamiyati', tin: '300000001' }]
    expect(matchOrginfo('"ÖZBEKISTON" MCHJ', hits)).toMatchObject({ kind: 'found', tin: '300000001', conf: 'exact' })
    expect(coreName('ÖZBEKISTON')).toBe(coreName("O'ZBEKISTON"))
  })
})

describe('the names the operator showed from orginfo (Dec 2026): how a person narrows the search by hand', () => {
  const hit = (name: string, tin: string, active = true) => ({ name, tin, active })

  test('a descriptor after the legal form is not part of the name: «… AKSIYADORLIK JAMIYATI SUG\'URTA TASHKILOTI» is «… aksiyadorlik jamiyati»', () => {
    for (const [court, reg, tin] of [
      ['"IMPEX-INSURANCE" AKSIYADORLIK JAMIYATI SUG\'URTA TASHKILOTI', '"IMPEX-INSURANCE" aksiyadorlik jamiyati', '308446198'],
      ['"GLOBAL INSURANCE GROUP" AKSIYADORLIK JAMIYATI SUG\'URTA TASHKILOTI', '"GLOBAL INSURANCE GROUP" aksiyadorlik jamiyati', '206957112'],
    ] as const) {
      // the first search is the name up to its form, the form kept: the register lists almost nobody else
      expect(searchTerms(court)[0]).toBe(court.replace(/"/g, '').replace(/ SUG'URTA TASHKILOTI$/, ''))
      expect(matchOrginfo(court, [hit(reg, tin)])).toMatchObject({ kind: 'found', tin, conf: 'exact' })
    }
    // a branch word after the form is another body: it is NOT dropped
    expect(dropDescriptor('"ABC" AKSIYADORLIK JAMIYATI TOSHKENT FILIALI')).toBe('"ABC" AKSIYADORLIK JAMIYATI TOSHKENT FILIALI')
    // a name that BEGINS with the form keeps its brand after it
    expect(dropDescriptor('AKSIYADORLIK JAMIYATI «UZBEKNEFTEGAZ»')).toBe('AKSIYADORLIK JAMIYATI «UZBEKNEFTEGAZ»')
  })

  test('Cyrillic look-alike letters inside a Latin word are the Latin letters', () => {
    const court = '\u0412iznesni Riv\u043ejlantirish B\u0430nki ATB'
    expect(searchTerms(court).every((t) => !/[\u0400-\u04ff]/.test(t))).toBe(true)
    expect(matchOrginfo(court, [hit('"Biznesni rivojlantirish banki" aksiyadorlik tijorat banki', '206916313')])).toMatchObject({ kind: 'found', tin: '206916313' })
    // a word that is really Cyrillic stays Cyrillic
    expect(searchTerms('ПРОКАБ МЧЖ')[0]).toBe('ПРОКАБ')
  })

  test('several companies with the name: the one with the court\'s legal form is it', () => {
    const court = '"DAR LYUKS" MAS\'ULIYATI CHEKLANGAN JAMIYAT'
    const hits = [hit('"DAR LYUKS" mas`uliyati cheklangan jamiyati', '304041334'), hit('DAR LYUKS xususiy korxonasi', '200000111'), hit('"DAR LYUKS" aksiyadorlik jamiyati', '200000222')]
    expect(legalFormOf(court)).toBe('mchj')
    expect(matchOrginfo(court, hits)).toMatchObject({ kind: 'found', tin: '304041334' })
    // two with the SAME form still cannot be told apart
    expect(matchOrginfo(court, [...hits, hit('"DAR LYUKS" mas`uliyati cheklangan jamiyati', '304041999')]).kind).toBe('ambiguous')
    // without a form in the court's name the old rule stands: several → none chosen
    expect(matchOrginfo('"DAR LYUKS"', hits).kind).toBe('ambiguous')
  })

  test('«GARANT BANK»AKSIYADORLIK JAMIYATI (no space after the quote): asked with its form first', () => {
    const court = '"GARANT BANK"AKSIYADORLIK JAMIYATI'
    expect(searchTerms(court)[0]).toBe('GARANT BANK AKSIYADORLIK JAMIYATI')
    expect(matchOrginfo(court, [hit('"Garant bank" aksiyadorlik jamiyati', '201053901')])).toMatchObject({ kind: 'found', tin: '201053901', conf: 'exact' })
  })

  test('the register writes «inspektsiyasi», the court «inspeksiyasi»', () => {
    expect(matchOrginfo('Namangan shahar davlat soliq inspeksiyasi', [hit('Namangan shahar davlat soliq inspektsiyasi', '200056541')])).toMatchObject({ kind: 'found', tin: '200056541', conf: 'exact' })
    expect(coreName('Federatsiya')).toBe(coreName('Federasiya'))
  })

  test('a bank BRANCH is its head office: the quoted name alone lists the head among the branches', () => {
    const court = 'ЧЭКИ "INVEST FINANCE BANK" АТБ СЕРГЕЛИ ФИЛИАЛИ'
    const hits = [
      hit('"Invest Finance Bank" aksiyadorlik jamiyati', '206942764'),
      hit('"INVEST FINANCE BANK" ATB Farg\'ona viloyat filiali kasaba uyushma qo\'mitasi', '207232089'),
      hit('"Invest Finance Bank" ATB Sergeli filiali', '207000001'),
    ]
    expect(searchTerms(court).some((t) => t === 'INVEST FINANCE BANK')).toBe(true)
    expect(matchOrginfo(court, hits).kind).toBe('none') // the full name matches nobody
    expect(matchHead(court, hits)).toMatchObject({ kind: 'found', tin: '206942764', conf: 'brand' })
    // not a branch name: never taken for the head
    expect(matchHead('"INVEST FINANCE BANK" ATB', hits).kind).toBe('none')
    // two heads cannot be told apart
    expect(matchHead(court, [...hits, hit('"INVEST FINANCE BANK" aksiyadorlik jamiyati', '206000000')]).kind).toBe('ambiguous')
    // a liquidated head is not taken
    expect(matchHead(court, [hit('"Invest Finance Bank" aksiyadorlik jamiyati', '206942764', false)]).kind).toBe('none')
  })
})
