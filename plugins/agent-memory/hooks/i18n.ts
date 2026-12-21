export type Locale = 'zh' | 'en'

export const msg = (locale: Locale, zh: string, en: string) => (locale === 'zh' ? zh : en)

export const truncate = (text: string, max: number) => {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, Math.max(1, max - 1))}…`
}

// CJK 等宽字符在终端 / 卡片里约占 2 个等宽单元；按显示宽度而非字符数度量，
// 避免长中文 Team / Expert 名称把右侧功能按钮挤出可视区。
const WIDE_CHAR_RE = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}|[\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6]/u
const charWidth = (ch: string) => (WIDE_CHAR_RE.test(ch) ? 2 : 1)

export const visualWidth = (text: string) => {
  let width = 0
  for (const ch of text) width += charWidth(ch)
  return width
}

/** 按显示宽度截断（汉字按 2 个等宽单元计），超宽时以省略号收尾。 */
export const truncateVisual = (text: string, maxWidth: number) => {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (maxWidth < 2) return clean.slice(0, Math.max(0, maxWidth))
  if (visualWidth(clean) <= maxWidth) return clean
  let width = 0
  let out = ''
  for (const ch of clean) {
    const w = charWidth(ch)
    if (width + w > maxWidth - 1) return `${out}…`
    width += w
    out += ch
  }
  return out
}
