// The search screen: a field of its own (focused on arrival) and the results under it, grouped. The bar's search button opens it; a chat link may open it with a query.
import { h } from '../ui/h.js'
import { Empty, ErrorBox, Field, List, Row, SectionLabel, Skeletons } from '../ui/components.js'
import { api } from '../core/api.js'
import { go, remember } from '../core/router.js'
import { num } from '../core/format.js'
import { courtName } from './common.js'
import { d } from '../core/text.js'
import { setHint } from '../shell.js'

const GROUPS = [['company', 'Kompaniyalar', 'company'], ['case', 'Ishlar', 'case'], ['bill', 'Kvitansiyalar', 'bill']]

function subOf(x) {
  if (x.kind === 'company' && x.partyOnly) return `STIR ${x.tin} · ${num(x.orders)} qaror · qarorlardagi tomon`
  if (x.kind === 'company') return `${x.name ? `STIR ${x.tin} · ` : ''}${num(x.bills)} toʻlov · ${num(x.found)} ish`
  if (x.kind === 'bill') return `${x.caseNumber ? `ish ${x.caseNumber} · ` : ''}${x.year}`
  return `${courtName(x.court)} · 20${x.year}`
}

export function search(route, { signal }) {
  const out = h('div', { class: 'stack' })
  let timer = 0
  let asked = 0
  const hint = () => out.replaceChildren(Empty('Ish raqami (2-1004-2603/8020), kvitansiya raqami, STIR yoki kompaniya nomini yozing.'))
  async function run(q) {
    const mine = ++asked
    if (q.length < 3) { hint(); return }
    out.replaceChildren(Skeletons(2))
    try {
      const j = await api.search(q, { signal })
      if (mine !== asked) return
      setHint(j.info)
      if (!j.hits.length) { out.replaceChildren(Empty(j.info?.ready ? 'Topilmadi.' : 'Zaxira hali yuklanmoqda, birozdan soʻng qayta urining.')); return }
      out.replaceChildren()
      for (const [kind, label, ic] of GROUPS) {
        const xs = j.hits.filter((x) => x.kind === kind)
        if (!xs.length) continue
        out.append(SectionLabel(`${label} (${xs.length}${xs.length >= 30 ? '+' : ''})`),
          List(...xs.map((x) => Row({ icon: ic, plain: x.kind === 'company' && !!x.name, title: x.kind === 'company' && x.name ? d(x.name) : x.key, sub: subOf(x), onOpen: () => go(kind === 'company' ? { name: 'company', key: x.tin } : { name: kind, key: x.key }) }))))
      }
    } catch (e) {
      if (e?.name === 'AbortError' || mine !== asked) return
      out.replaceChildren(ErrorBox(e.message, () => run(q)))
    }
  }
  const field = Field({ placeholder: 'Ish, kvitansiya, STIR yoki nom', value: route.q || '', onInput: (v) => {
    clearTimeout(timer)
    timer = setTimeout(() => { remember({ name: 'search', q: v.trim() }); run(v.trim()) }, 220)
  } })
  run((route.q || '').trim())
  setTimeout(() => field.input.focus(), 50)
  return h('div', { class: 'screen stack' }, field.el, out)
}
