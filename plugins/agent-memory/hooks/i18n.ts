export type Locale = 'zh' | 'en'

export const msg = (locale: Locale, zh: string, en: string) => (locale === 'zh' ? zh : en)

export const truncate = (text: string, max: number) => {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, Math.max(1, max - 1))}…`
}
