import type { CoreEngineInterface } from 'claude-code'
import type { AgentMemoryLocalSkillItem, AgentMemorySelection } from '../types'
import { createSkill, importMemories } from './api'
import type { AgentMemoryApiContext, ApiHost, SkillResourceFile } from './api'

export type LocalFsHost = ApiHost & Pick<CoreEngineInterface, 'fs' | 'env'>

export type LocalSkillCandidate = AgentMemoryLocalSkillItem & {
  content: string
  resources: SkillResourceFile[]
}

export type LocalSessionCandidate = {
  sessionId: string
  path: string
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
}

function joinPath(base: string, child: string): string {
  const cleanBase = base.replace(/[\\/]+$/, '')
  const cleanChild = child.replace(/^[\\/]+/, '')
  return `${cleanBase}/${cleanChild}`
}

function parseSkillFrontmatter(content: string, fallbackName: string): { name: string; description: string } {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!match?.[1]) {
    const firstHeading = content.match(/^#\s+(.+)$/m)?.[1]?.trim()
    return {
      name: fallbackName,
      description: firstHeading ?? '',
    }
  }
  const fm = match[1]
  const nameMatch = fm.match(/^name:\s*["']?([^"'\r\n]+)["']?/m)
  const descMatch = fm.match(/^description:\s*["']?([^"'\r\n]+)["']?/m)
  return {
    name: (nameMatch?.[1]?.trim() || fallbackName).slice(0, 64),
    description: descMatch?.[1]?.trim() ?? '',
  }
}

async function readSkillDirResources(
  $: Pick<CoreEngineInterface, 'fs'>,
  dirPath: string,
  prefix = '',
  depth = 0,
): Promise<SkillResourceFile[]> {
  if (depth > 2) return []
  let entries: Array<{ name: string; kind: string }>
  try {
    entries = await $.fs.list(dirPath)
  } catch {
    return []
  }
  const files: SkillResourceFile[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    if (depth === 0 && entry.name.toLowerCase() === 'skill.md') continue
    const full = joinPath(dirPath, entry.name)
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.kind === 'dir') {
      const nested = await readSkillDirResources($, full, rel, depth + 1)
      files.push(...nested)
    } else if (entry.kind === 'file') {
      try {
        const text = await $.fs.read(full)
        if (typeof text === 'string' && text.length <= 200_000) {
          files.push({
            path: rel,
            content: text,
            encoding: 'utf-8',
            ...(rel.endsWith('.sh') ? { is_executable: true } : {}),
          })
        }
      } catch {
        // skip unreadable or oversized binary files
      }
    }
    if (files.length >= 20) break
  }
  return files
}

async function scanSkillsRoot(
  $: Pick<CoreEngineInterface, 'fs'>,
  rootDir: string,
  scope: 'project' | 'global',
): Promise<LocalSkillCandidate[]> {
  try {
    if (!(await $.fs.exists(rootDir))) return []
  } catch {
    return []
  }
  let entries: Array<{ name: string; kind: string }>
  try {
    entries = await $.fs.list(rootDir)
  } catch {
    return []
  }
  const results: LocalSkillCandidate[] = []
  for (const entry of entries) {
    if (entry.kind !== 'dir' || entry.name.startsWith('.')) continue
    const skillDir = joinPath(rootDir, entry.name)
    const skillMdPath = joinPath(skillDir, 'SKILL.md')
    try {
      if (!(await $.fs.exists(skillMdPath))) continue
      const content = await $.fs.read(skillMdPath)
      if (typeof content !== 'string' || content.trim() === '') continue
      const meta = parseSkillFrontmatter(content, entry.name)
      const resources = await readSkillDirResources($, skillDir)
      results.push({
        name: meta.name,
        description: meta.description,
        path: skillMdPath,
        scope,
        resourceCount: resources.length,
        content,
        resources,
      })
    } catch {
      // skip unreadable skill dir
    }
  }
  return results
}

export async function scanLocalSkills(
  $: Pick<CoreEngineInterface, 'fs' | 'env'>,
  workspacePath: string,
): Promise<LocalSkillCandidate[]> {
  const seen = new Set<string>()
  const collected: LocalSkillCandidate[] = []
  const roots: Array<{ dir: string; scope: 'project' | 'global' }> = []
  if (workspacePath.trim() !== '') {
    roots.push({ dir: joinPath(workspacePath, '.claude/skills'), scope: 'project' })
  }
  const home = (await $.env.get('HOME').catch(() => undefined)) ?? ''
  if (home.trim() !== '') {
    roots.push({ dir: joinPath(home, '.claude/skills'), scope: 'global' })
  }
  for (const root of roots) {
    const found = await scanSkillsRoot($, root.dir, root.scope)
    for (const item of found) {
      const key = item.name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      collected.push(item)
    }
  }
  return collected
}

function extractTextContent(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim()
  if (!Array.isArray(raw)) return ''
  const parts: string[] = []
  for (const block of raw) {
    if (typeof block === 'string') {
      if (block.trim()) parts.push(block.trim())
    } else if (block && typeof block === 'object' && !Array.isArray(block)) {
      const record = block as Record<string, unknown>
      if (record.type === 'text' && typeof record.text === 'string' && record.text.trim()) {
        parts.push(record.text.trim())
      }
    }
  }
  return parts.join('\n').trim()
}

export async function scanRecentLocalSessions(
  $: Pick<CoreEngineInterface, 'fs' | 'env'>,
  maxSessions = 5,
): Promise<LocalSessionCandidate[]> {
  const home = (await $.env.get('HOME').catch(() => undefined)) ?? ''
  if (home.trim() === '') return []
  const projectsRoot = joinPath(home, '.claude/projects')
  try {
    if (!(await $.fs.exists(projectsRoot))) return []
  } catch {
    return []
  }
  let projectDirs: Array<{ name: string; kind: string; mtimeMs: number }>
  try {
    projectDirs = await $.fs.list(projectsRoot)
  } catch {
    return []
  }

  const files: Array<{ path: string; name: string; mtimeMs: number }> = []
  for (const dir of projectDirs.filter(d => d.kind === 'dir').slice(0, 12)) {
    const dirPath = joinPath(projectsRoot, dir.name)
    try {
      const entries = await $.fs.list(dirPath)
      for (const entry of entries) {
        if (entry.kind === 'file' && entry.name.endsWith('.jsonl')) {
          files.push({ path: joinPath(dirPath, entry.name), name: entry.name, mtimeMs: entry.mtimeMs })
        }
      }
    } catch {
      // ignore unreadable project dir
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)

  const sessions: LocalSessionCandidate[] = []
  for (const file of files.slice(0, maxSessions)) {
    try {
      const text = await $.fs.read(file.path)
      if (typeof text !== 'string' || text.trim() === '') continue
      const messages: Array<{ role: 'user' | 'assistant'; content: string }> = []
      for (const line of text.split('\n')) {
        const clean = line.trim()
        if (clean === '') continue
        let parsed: Record<string, unknown>
        try {
          parsed = JSON.parse(clean) as Record<string, unknown>
        } catch {
          continue
        }
        const msgObj = parsed.message && typeof parsed.message === 'object'
          ? (parsed.message as Record<string, unknown>)
          : parsed
        const role = msgObj.role === 'user' || parsed.type === 'user'
          ? 'user'
          : (msgObj.role === 'assistant' || parsed.type === 'assistant' ? 'assistant' : null)
        if (!role) continue
        const body = extractTextContent(msgObj.content ?? parsed.content)
        if (body.length < 5) continue
        messages.push({ role, content: body.slice(0, 4000) })
        if (messages.length >= 60) break
      }
      if (messages.length > 0) {
        sessions.push({
          sessionId: file.name.replace(/\.jsonl$/, ''),
          path: file.path,
          messages,
        })
      }
    } catch {
      // skip oversized or unreadable jsonl
    }
  }
  return sessions
}

export async function importLocalSkillsToAgent(
  $: LocalFsHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  candidates: readonly LocalSkillCandidate[],
): Promise<{ imported: string[]; skipped: string[]; failed: string[] }> {
  const imported: string[] = []
  const skipped: string[] = []
  const failed: string[] = []
  for (const skill of candidates) {
    try {
      await createSkill($, api, selection, {
        name: skill.name,
        content: skill.content,
        resources: skill.resources,
      })
      imported.push(skill.name)
    } catch (error) {
      const msgText = error instanceof Error ? error.message : String(error)
      if (/42201|duplicate|already exists/i.test(msgText)) {
        skipped.push(skill.name)
      } else {
        failed.push(`${skill.name}: ${msgText}`)
      }
    }
  }
  return { imported, skipped, failed }
}

export async function importLocalSessionsToAgent(
  $: LocalFsHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  sessions: readonly LocalSessionCandidate[],
): Promise<{ imported: number; messages: number; failed: string[] }> {
  let imported = 0
  let messages = 0
  const failed: string[] = []
  for (const session of sessions) {
    try {
      await importMemories($, api, selection, session.sessionId, session.messages)
      imported += 1
      messages += session.messages.length
    } catch (error) {
      failed.push(`${session.sessionId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { imported, messages, failed }
}
