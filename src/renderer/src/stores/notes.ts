import { computed } from 'vue'
import { records } from './browser'

export interface Note {
  id: string
  text: string
  time: number
  title?: string
  folder?: string
}

export interface NoteFolder {
  id: string
  name: string
  parent: string
}

export const notes = records<Note>('notes', 200)
export const noteFolders = records<NoteFolder>('note-folders')

// Older notes only had text and a timestamp. Timestamps need not be unique.
for (const note of notes.value) {
  if (!note.id) note.id = crypto.randomUUID()
  if (typeof note.text !== 'string') note.text = String(note.text ?? '')
  if (note.folder && !noteFolders.value.some(f => f.id === note.folder)) delete note.folder
}

export function addNote(text = '', folder = '') {
  const id = crypto.randomUUID()
  notes.value.unshift({ id, text, time: Date.now(), folder })
  return id
}

export function noteTitle(note: Note) {
  const first = note.text.trimStart().split(/\r?\n/, 1)[0]
  return note.title || first.replace(/^#{1,6}\s+/, '').replace(/[*_`]/g, '').trim().slice(0, 80) || '未命名笔记'
}

export const folderPaths = computed(() => {
  const paths: { id: string; path: string }[] = []
  function visit(parent: string, prefix: string) {
    for (const folder of noteFolders.value) {
      if (folder.parent !== parent) continue
      const path = prefix + folder.name
      paths.push({ id: folder.id, path })
      visit(folder.id, path + ' / ')
    }
  }
  visit('', '')
  return paths
})

export function removeFolder(folder: NoteFolder) {
  // Keep the whole subtree accessible when its containing folder goes away.
  for (const note of notes.value) if (note.folder === folder.id) note.folder = folder.parent
  for (const child of noteFolders.value) {
    if (child.parent !== folder.id) continue
    const name = child.name
    let suffix = 2
    while (noteFolders.value.some(f => f.parent === folder.parent && f.name === child.name)) {
      child.name = name + ' ' + suffix++
    }
    child.parent = folder.parent
  }
  noteFolders.value = noteFolders.value.filter(f => f.id !== folder.id)
}
