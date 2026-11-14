import { Compartment } from '@codemirror/state'

/**
 * 编辑器配置槽必须在所有 EditorPane 实例 / 所有保存下来的 EditorState 之间共享。
 * 否则切换视图模式后，新实例用新的 Compartment 去 reconfigure 旧 State 里的
 * Compartment，设置就不会生效。
 */
export const wrapCompartment = new Compartment()
export const tabSizeCompartment = new Compartment()
