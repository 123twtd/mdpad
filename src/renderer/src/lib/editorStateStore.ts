import type { EditorState } from '@codemirror/state'
import type { FileCategory } from '../../../shared/types'

/**
 * 按标签保存的 CodeMirror 状态。
 * 必须是模块级单例：放在 .vue 的 <script setup> 顶层会变成每个组件实例一份，
 * 组件一旦卸载（切换编辑/预览/分栏）状态就会丢失。
 */
export interface SavedEditorState {
  state: EditorState
  category: FileCategory
  scrollTop: number
  scrollLeft: number
}

export const savedEditorStates = new Map<string, SavedEditorState>()
