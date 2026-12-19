import { useCallback, useEffect, useRef } from 'react'
import type { editor } from 'monaco-editor'
import type { FileTab } from '../types'

// A file owns one model per side, even when the editor is temporarily unmounted.
// Monaco's undo stack lives on the model, while the scroll position lives on the view.
export function useProjectModels(files: FileTab[], split: boolean) {
  const models = useRef(new Set<editor.ITextModel>())
  const views = useRef(new WeakMap<editor.ITextModel, editor.ICodeEditorViewState>())

  useEffect(() => {
    const open = models.current
    return () => {
      for (const model of open) model.dispose()
      open.clear()
    }
  }, [])
  useEffect(() => {
    for (const model of models.current) {
      const { authority, path } = model.uri
      if ((!split && authority === 'split') || !files.some(file => file.id === path.slice(1))) {
        model.dispose()
        models.current.delete(model)
      }
    }
  }, [files, split])

  return useCallback((instance: editor.IStandaloneCodeEditor) => {
    function remember() {
      const model = instance.getModel()
      if (!model) return
      models.current.add(model)
      const view = views.current.get(model)
      if (view) instance.restoreViewState(view)
    }
    remember()
    instance.onWillChangeModel(() => {
      const model = instance.getModel()
      const state = instance.saveViewState()
      if (model && state) views.current.set(model, state)
    })
    instance.onDidChangeModel(remember)
  }, [])
}

// Each pane needs its own key handler so switching focus preserves its Vim mode.
export function useVim(enabled: boolean, ref: React.RefObject<editor.IStandaloneCodeEditor | null>, version: number) {
  const status = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const instance = ref.current
    const node = status.current
    if (!enabled || !instance || !node) return
    let mode: { dispose(): void } | undefined
    let cancelled = false
    const dispose = () => {
      cancelled = true
      mode?.dispose()
      mode = undefined
    }
    const listener = instance.onDidDispose(dispose)
    import('monaco-vim').then(({ initVimMode }) => {
      if (!cancelled) mode = initVimMode(instance, node)
    }).catch(err => console.warn('Failed to initialize Vim mode:', err))
    return () => {
      listener.dispose()
      dispose()
    }
  }, [enabled, ref, version])
  return status
}
