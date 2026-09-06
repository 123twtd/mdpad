import type { MdPadApi } from '../shared/types'

declare global {
  interface Window {
    mdpad: MdPadApi
  }
}
