import { useState, useCallback } from 'react'
import type { Language } from '../types'
import './FileManager.css'

export interface ProjectFile {
  id: string
  name: string
  code: string
  language: Language
  isMain?: boolean
}

interface FileManagerProps {
  files: ProjectFile[]
  activeFileId: string
  onFileSelect: (fileId: string) => void
  onFileCreate: (name: string, language: Language) => void
  onFileDelete: (fileId: string) => void
  onFileRename: (fileId: string, newName: string) => void
  onSetMainFile: (fileId: string) => void
}

const FILE_EXTENSIONS: Record<string, Language> = {
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.hpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
  '.zig': 'zig',
  '.rs': 'rust',
}

const DEFAULT_EXTENSIONS: Record<Language, string> = {
  c: '.c',
  cpp: '.cpp',
  zig: '.zig',
  rust: '.rs',
}

const LANGUAGE_COLORS: Record<Language, string> = {
  c: '#555eb7',
  cpp: '#f34b7d',
  zig: '#f7a41d',
  rust: '#dea584',
}

export function FileManager({
  files,
  activeFileId,
  onFileSelect,
  onFileCreate,
  onFileDelete,
  onFileRename,
  onSetMainFile,
}: FileManagerProps) {
  const [isCreating, setIsCreating] = useState(false)
  const [newFileName, setNewFileName] = useState('')
  const [editingFileId, setEditingFileId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [contextMenu, setContextMenu] = useState<{ fileId: string; x: number; y: number } | null>(null)

  const handleCreateFile = useCallback(() => {
    if (!newFileName.trim()) return

    let name = newFileName.trim()
    let language: Language = 'c'

    // Detect language from extension
    const ext = Object.keys(FILE_EXTENSIONS).find(e => name.endsWith(e))
    if (ext) {
      language = FILE_EXTENSIONS[ext]
    } else {
      // Add default extension based on existing files
      const firstFile = files[0]
      language = firstFile?.language || 'c'
      name += DEFAULT_EXTENSIONS[language]
    }

    onFileCreate(name, language)
    setNewFileName('')
    setIsCreating(false)
  }, [newFileName, files, onFileCreate])

  const handleRename = useCallback(() => {
    if (editingFileId && editingName.trim()) {
      onFileRename(editingFileId, editingName.trim())
    }
    setEditingFileId(null)
    setEditingName('')
  }, [editingFileId, editingName, onFileRename])

  const handleContextMenu = (e: React.MouseEvent, fileId: string) => {
    e.preventDefault()
    e.stopPropagation()
    setContextMenu({ fileId, x: e.clientX, y: e.clientY })
  }

  const closeContextMenu = () => setContextMenu(null)

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      if (isCreating) {
        handleCreateFile()
      } else if (editingFileId) {
        handleRename()
      }
    } else if (e.key === 'Escape') {
      setIsCreating(false)
      setEditingFileId(null)
      setNewFileName('')
      setEditingName('')
    }
  }

  const handleTabClose = (e: React.MouseEvent, fileId: string) => {
    e.stopPropagation()
    if (files.length > 1) {
      onFileDelete(fileId)
    }
  }

  const handleTabDoubleClick = (e: React.MouseEvent, file: ProjectFile) => {
    e.stopPropagation()
    setEditingFileId(file.id)
    setEditingName(file.name)
  }

  return (
    <div className="editor-tabs" onClick={closeContextMenu}>
      <div className="tabs-container">
        {files.map((file) => (
          <div
            key={file.id}
            className={`editor-tab ${file.id === activeFileId ? 'active' : ''} ${file.isMain ? 'main-file' : ''}`}
            onContextMenu={(e) => handleContextMenu(e, file.id)}
            onDoubleClick={(e) => handleTabDoubleClick(e, file)}
          >
            {editingFileId === file.id ? (
              <input
                type="text"
                value={editingName}
                onChange={(e) => setEditingName(e.target.value)}
                onBlur={handleRename}
                onKeyDown={handleKeyDown}
                onClick={(e) => e.stopPropagation()}
                autoFocus
                className="tab-rename-input"
              />
            ) : (
              <button type="button" className="tab-select" aria-pressed={file.id === activeFileId}
                aria-label={`Select file ${file.name}`} onClick={() => onFileSelect(file.id)}>
                <span
                  className="tab-icon"
                  style={{ backgroundColor: LANGUAGE_COLORS[file.language] }}
                >
                  {file.language === 'c' ? 'C' : file.language === 'cpp' ? '++' : file.language === 'zig' ? 'Z' : file.language === 'rust' ? 'Rs' : '?'}
                </span>
                <span className="tab-name">{file.name}</span>
                {files.length > 1 && file.isMain && <span className="tab-main-indicator" title="Entry point">main</span>}
              </button>
            )}
            {files.length > 1 && (
              <button
                className="tab-close"
                onClick={(e) => handleTabClose(e, file.id)}
                title="Close file"
                aria-label={`Close file ${file.name}`}
              >
                ×
              </button>
            )}
          </div>
        ))}

        {isCreating ? (
          <div className="editor-tab new-tab">
            <input
              type="text"
              value={newFileName}
              onChange={(e) => setNewFileName(e.target.value)}
              onBlur={() => {
                if (!newFileName.trim()) setIsCreating(false)
                else handleCreateFile()
              }}
              onKeyDown={handleKeyDown}
              placeholder="filename.c"
              autoFocus
              className="tab-new-input"
            />
          </div>
        ) : (
          <button
            className="tab-add-btn"
            onClick={() => setIsCreating(true)}
            title="Add new file (Ctrl+N)"
            aria-label="Add new file"
          >
            +
          </button>
        )}
      </div>

      {/* Context menu */}
      {contextMenu && (
        <div
          className="tab-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          <button onClick={() => {
            const file = files.find(f => f.id === contextMenu.fileId)
            if (file) {
              setEditingFileId(file.id)
              setEditingName(file.name)
            }
            closeContextMenu()
          }}>
            Rename
          </button>
          <button onClick={() => {
            onSetMainFile(contextMenu.fileId)
            closeContextMenu()
          }}>
            Set as Entry Point
          </button>
          <hr />
          <button
            className="delete-action"
            onClick={() => {
              if (files.length > 1) {
                onFileDelete(contextMenu.fileId)
              }
              closeContextMenu()
            }}
            disabled={files.length <= 1}
          >
            Close
          </button>
        </div>
      )}
    </div>
  )
}

export default FileManager
