// A voice glossary: the right word, then the ways dictation mishears it. One markdown file per project:
//
//   ## Always
//   - Jira: giro, jiro
//   ## Depends
//   - Jira: gear, guitar (when it means tickets)
//
// "Always" forms are swapped by code. "Depends" forms are ordinary words too, so the model decides.

export type Section = 'always' | 'depends'
export type Entry = { section: Section; right: string; heard: string[]; hint: string }

const HEADING = /^##\s+(always|depends)\b/i
const ENTRY = /^-\s+([^:]+):\s*(.+)$/

export function parseGlossary(markdown: string): Entry[] {
  const entries: Entry[] = []
  let section: Section | null = null
  for (const line of markdown.split('\n')) {
    if (/^#{1,6}\s/.test(line)) {
      const heading = line.match(HEADING)
      section = heading ? (heading[1]!.toLowerCase() as Section) : null
      continue
    }
    const entry = section && line.match(ENTRY)
    if (!section || !entry) continue
    const hint = entry[2]!.match(/\(([^)]*)\)\s*$/)
    const forms = hint ? entry[2]!.slice(0, hint.index) : entry[2]!
    entries.push({
      section,
      right: entry[1]!.trim(),
      heard: forms.split(',').map(form => form.trim()).filter(Boolean),
      hint: hint?.[1]?.trim() ?? '',
    })
  }
  return entries
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Whole words only, and never inside a path, a URL, an identifier or a flag.
function formsPattern(forms: string[]): RegExp {
  const longestFirst = [...forms].sort((a, b) => b.length - a.length)
  const body = longestFirst.map(form => escape(form).replace(/\s+/g, '\\s+') + (form.length > 2 ? "(?:'?s)?" : ''))
  return new RegExp(`(?<![\\w/.@#$\`=-])(?:${body.join('|')})(?![\\w/\`=-]|[.:]\\w)`, 'gi')
}

export type Swap = { from: string; to: string }

export function applyAlways(text: string, entries: Entry[]): { text: string; swaps: Swap[] } {
  const rightOf = new Map<string, string>()
  for (const entry of entries) {
    if (entry.section === 'always') for (const form of entry.heard) rightOf.set(form.toLowerCase(), entry.right)
  }
  if (rightOf.size === 0) return { text, swaps: [] }

  const swaps: Swap[] = []
  const swapped = text.replace(formsPattern([...rightOf.keys()]), found => {
    const plain = found.toLowerCase().replace(/\s+/g, ' ')
    const suffix = rightOf.has(plain) ? '' : (plain.match(/'?s$/)?.[0] ?? '')
    const right = rightOf.get(suffix ? plain.slice(0, -suffix.length) : plain)
    if (right === undefined) return found
    const to = right + suffix
    if (to !== found) swaps.push({ from: found, to })
    return to
  })
  return { text: swapped, swaps }
}

// What the spell checker is told: words to leave alone, and which doubtful forms this text holds.
export function glossaryRules(text: string, entries: Entry[]): string {
  if (entries.length === 0) return ''
  const known = [...new Set(entries.map(entry => entry.right))]
  const doubtful: string[] = []
  for (const entry of entries) {
    if (entry.section !== 'depends') continue
    const found = entry.heard.filter(form => formsPattern([form]).test(text))
    if (found.length === 0) continue
    doubtful.push(`- "${found.join('", "')}" may be a mishearing of "${entry.right}"${entry.hint ? ` (${entry.hint})` : ''}`)
  }
  const rules = [`These are real names and terms. Never change them: ${known.join(', ')}.`]
  if (doubtful.length > 0) {
    rules.push(
      'The text was dictated, and these words in it may have been misheard. Replace one with its term when the sentence reads as being about that term. Leave it when the ordinary word makes sense.',
      ...doubtful,
    )
  }
  return rules.join('\n')
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const clean = (text: string) => text.replace(/[\r\n,:()"“”]+/g, ' ').replace(/\s+/g, ' ').trim()

export type Change = { markdown: string; message: string; isChanged: boolean }

export function addToGlossary(
  markdown: string,
  input: { heard: string; right: string; isAlways: boolean; hint?: string },
): Change {
  const heard = clean(input.heard)
  const right = clean(input.right)
  const hint = clean(input.hint ?? '')
  const refuse = (message: string): Change => ({ markdown, message, isChanged: false })
  if (!heard || !right) return refuse('Give both the misheard word and the right one.')
  if (heard.length > 60 || right.length > 60) return refuse('Too long: add a word or a short phrase.')
  if (same(heard, right)) return refuse(`"${heard}" and "${right}" are the same.`)

  const entries = parseGlossary(markdown)
  if (entries.some(entry => same(entry.right, heard))) {
    return refuse(`"${heard}" is itself a right word in the glossary, so it can't be corrected to something else.`)
  }
  const holder = entries.find(entry => entry.heard.some(form => same(form, heard)))
  if (holder) {
    return refuse(
      same(holder.right, right)
        ? `Already there: ${heard} → ${holder.right}.`
        : `"${heard}" already goes to "${holder.right}". Remove it first if that is wrong.`,
    )
  }

  // Short forms collide with too much to swap blindly.
  const section: Section = input.isAlways && heard.length > 3 ? 'always' : 'depends'
  const lines = markdown.split('\n')
  const start = lines.findIndex(line => line.match(HEADING)?.[1]?.toLowerCase() === section)
  if (start === -1) {
    lines.push('', `## ${section === 'always' ? 'Always' : 'Depends'}`, '')
  }
  const from = start === -1 ? lines.length : start + 1
  const next = lines.findIndex((line, i) => i >= from && /^#{1,6}\s/.test(line))
  const end = next === -1 ? lines.length : next

  // A form with its own hint gets its own line, so the hint stays with it.
  const row = lines.findIndex((line, i) => {
    const entry = i >= from && i < end ? line.match(ENTRY) : null
    return entry !== null && same(entry[1]!.trim(), right) && !hint && !/\)\s*$/.test(line)
  })
  if (row !== -1) {
    lines[row] = `${lines[row]!.trimEnd()}, ${heard}`
  } else {
    let at = end
    while (at > from && lines[at - 1]!.trim() === '') at--
    lines.splice(at, 0, `- ${right}: ${heard}${hint ? ` (${hint})` : ''}`)
  }
  return {
    markdown: lines.join('\n').trimEnd() + '\n',
    message: `Added: ${heard} → ${right}${section === 'depends' ? ' (only when the sentence fits)' : ''}.`,
    isChanged: true,
  }
}

export function removeFromGlossary(markdown: string, form: string): Change {
  const heard = clean(form)
  let removed = ''
  const lines = markdown.split('\n').flatMap(line => {
    const entry = parseGlossary(`## Always\n${line}`)[0]
    if (!entry || !entry.heard.some(other => same(other, heard))) return [line]
    removed = entry.right
    const rest = entry.heard.filter(other => !same(other, heard))
    return rest.length === 0 ? [] : [`- ${entry.right}: ${rest.join(', ')}${entry.hint ? ` (${entry.hint})` : ''}`]
  })
  if (!removed) return { markdown, message: `"${heard}" isn't in the glossary.`, isChanged: false }
  return { markdown: lines.join('\n'), message: `Removed: ${heard} → ${removed}.`, isChanged: true }
}
