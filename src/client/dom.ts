export function element<T extends HTMLElement>(id: string, kind: new () => T): T
export function element(id: string): HTMLElement
export function element(id: string, kind = HTMLElement): HTMLElement {
  const node = document.getElementById(id)
  if (!(node instanceof kind)) throw new Error(`Missing page element: ${id}`)
  return node
}
